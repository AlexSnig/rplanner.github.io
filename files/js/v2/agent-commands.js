// Everything an agent can do in the editor. This file is loaded twice: the browser runs the commands,
// and mcp/server.mjs reads the same definitions to publish them as MCP tools.
//
// To expose a new editor feature, add one define() here and a call to it in mcp/tests/editor.test.mjs.
//   kind  'read' – only reads; 'view' – may change what is shown; 'edit' – changes the project.
//         Edits take a revision, run as a transaction and become one undo step.
//   sheet the sheet an edit has to run on (data-plan name), or a function of the arguments.
//   run   receives the arguments, agentBridge and, for edits, the list of warnings shown by the editor.
//         Whatever it returns is the result. Throw an Error with advice the agent can act on.
const agentCommands = (() => {
    const commands = new Map();
    const boardModel = typeof boards === 'undefined' ? require('./boards.js') : boards;

    // Record collections of a plan, schema 3. Every one is an object keyed by record ID.
    const LINES = ['cables', 'cables_socket', 'cables_conditioner', 'cables_warm_floor', 'led_strips', 'line_strips',
        'stripes_light', 'pipes', 'pipes_conditioner', 'pipes_heat', 'pipes_ventilation', 'pipes_warm_floor', 'warm_floors', 'freelines'];
    const collections = ['walls', 'pillars', 'rigels', 'rooms2', 'items', ...LINES, 'comments', 'rulers', 'free_figures'];

    const text = description => ({type: 'string', minLength: 1, description});
    const number = (description, limits = {}) => ({type: 'number', description, ...limits});
    const list = (items, description, limits = {}) => ({type: 'array', items, description, minItems: 1, maxItems: 200, ...limits});
    const object = (properties, required = [], description) => ({
        type: 'object', properties, required, additionalProperties: false, ...(description && {description})
    });
    const point = description => object({x: {type: 'number'}, y: {type: 'number'}}, ['x', 'y'], description);
    const collection = {enum: collections, description: 'Collection of the plan. cables = light switch groups, cables_socket = electrical wiring.'};

    function define(name, {description, input = {}, required = [], kind, ...rest}) {
        if (commands.has(name)) throw new Error('Duplicate agent command: ' + name);
        if (kind === 'edit') {
            input = {...input, revision: {type: 'string', description: 'Revision from the latest read or edit of this project.'}};
            required = [...required, 'revision'];
        }
        commands.set(name, {name, description, kind, inputSchema: object(input, required), ...rest});
    }

    // ---- helpers that run in the editor ----

    const round = value => Math.round(value * 100) / 100;
    const position = p => p && {x: round(p.x), y: round(p.y)};
    const toolTitle = name => global_tools[name]?.title || name;
    const storages = () => ({
        walls: WALLS, pillars: PILLARS, rigels: RIGELS, rooms2: ROOMS2, items: ITEMS, cables: CABLES,
        cables_socket: CABLES_SOCKET, cables_conditioner: CABLES_CONDITIONER, cables_warm_floor: CABLES_WARM_FLOOR,
        led_strips: LED_STRIPS, line_strips: LINE_STRIPS, stripes_light: STRIPES_LIGHT, pipes: PIPES,
        pipes_conditioner: PIPES_CONDITIONER, pipes_heat: PIPES_HEAT, pipes_ventilation: PIPES_VENTILATION,
        pipes_warm_floor: PIPES_WARM_FLOOR, warm_floors: WARM_FLOORS, freelines: FREE_LINES,
        comments: COMMENTS, rulers: RULERS, free_figures: FREE_FIGURES
    });

    function record(name, id) {
        const found = storages()[name][id];
        if (found) return found;
        if (name !== 'rooms2') throw new Error(`No "${id}" in ${name}. Use list_objects to find IDs.`);
        const rooms = Object.values(ROOMS2).map(room => room.id + (roomName(room) && ` (${roomName(room)})`));
        throw new Error(`No room "${id}". Pass the ID of one of: ${rooms.join(', ') || 'none, the plan has no closed rooms yet'}.`);
    }

    function lineTools() {
        return manager_lining.get_all_lining().flatMap(lining => lining.tools.map(name => ({name, lining})));
    }

    const FINISH_GROUPS = ['wall_elements', 'floor_elements', 'ceiling_elements', 'molding'];
    // Tools of the catalog that are modes of the mouse rather than something to place.
    const isEraser = name => /^(break|remove|anchor_|zone|electrospot_node$)|_remove$/.test(name);

    // How a catalog entry is put on the plan, and the command that does it.
    function kindOf(name) {
        const {group} = global_tools[name] || {};
        if (lineTools().some(tool => tool.name === name)) return 'line';
        if (name in OPENINGS) return 'opening';
        if (name in PARTITIONS || ['wall', 'balcony'].includes(name)) return 'wall';
        if (['pillar', 'gypsum_box'].includes(name)) return 'pillar';
        if (['rigel', 'ceiling_rigel'].includes(name)) return 'beam';
        if (name === 'ceiling_niche') return 'niche';
        if (isEraser(name) || group === 'walls' || group === 'doors') return null;
        return FINISH_GROUPS.includes(group) ? 'finish' : 'item';
    }
    const COMMAND_OF = {line: 'connect', opening: 'add_opening', wall: 'add_walls', pillar: 'add_pillar', beam: 'add_beam', niche: 'add_ceiling_niche', finish: 'set_finish', item: 'add_items'};

    function sheetsOf(tool) {
        return Object.keys(tool.plan || {});
    }

    function roomAt(p) {
        return Object.values(ROOMS2).find(room => room.polygon.length && LIB.isPointOverPolygon(p, room.polygon));
    }

    function roomName(room) {
        const names = (room.zones || []).map(zone => zone.name).filter(name => name && name !== 'none');
        return names.join(', ') || (room.name !== 'none' ? room.name : '');
    }

    function describe(name, value) {
        const base = {id: value.id};
        if (name === 'walls') return {...base, sheet: rename_plan(value.plan), p1: position(value.p1), p2: position(value.p2),
            depth: value.depth, height: value.height, material: value.material === 'none' ? undefined : value.material,
            balcony: value.role === 'balcony' || undefined, demolished: value.demount ? true : undefined, openings: Object.values(value.holes || {}).map(hole => ({id: hole.id, type: hole.type, width: hole.width, distance: round(hole.p1d), demolished: hole.demount ? true : undefined}))};
        if (name === 'rooms2') return {...base, name: roomName(value), area_m2: value.area, points: value.points.map(position), finishes: finishesOf(value)};
        if (name === 'items') return {...base, name: value.name, title: toolTitle(value.name), point: position(value.pc), angle: round(value.angle || 0),
            room: value.id_room || undefined, sheets: Object.keys(value.plan || {}).map(key => rename_plan(key) || key),
            posts: value.socket_group?.map(post => ({id: value.id + '|s|' + post.id, name: post.name, title: toolTitle(post.name)}))};
        if (LINES.includes(name)) return {...base, type: value.type, length_m: value.length, group: value.control_number,
            points: value.vertexes.map(vertex => ({id: vertex.id, type: vertex.type, point: position(vertex.point)}))};
        if (name === 'comments') return {...base, text: value.text, sheet: rename_plan(value.plan) || value.plan, point: position(value.p)};
        if (name === 'rulers') return {...base, sheet: rename_plan(value.plan) || value.plan, p1: position(value.p1), p2: position(value.p2)};
        return {...base, type: value.type || value.role, point: position(value.pc), width: value.width, height: value.height};
    }

    // JSON merge patch (RFC 7396): null removes a field, objects merge, everything else replaces.
    // The core reads a number in the place of an object as an empty object, so a value has to keep its form. It also compares
    // flags strictly: 1 is not true. Two fields are written either way.
    const LOOSE = {'dimensions.display': value => [0, 1, true, false].includes(value), 'over_floor.value': value => isHeight(value)};
    const formOf = value => Array.isArray(value) ? 'a list' : value && typeof value === 'object' ? 'an object' : 'a plain value';
    const isPoint = value => Number.isFinite(value?.x) && Number.isFinite(value?.y);
    // Without these the core draws a record wrongly, puts its own value back or drops the record.
    const NEEDED = ['name', 'plan', 'type', 'role', 'material', 'group', 'opening', 'text', 'label', 'items', 'holes', 'dimensions', 'over_floor'];
    const isNeeded = (key, value) => NEEDED.includes(key) || ['number', 'boolean'].includes(typeof value) || Array.isArray(value) || isPoint(value);
    function merge(target, patch, path = '') {
        const isEmpty = target === null || target === undefined || (typeof target === 'object' && !Object.keys(target).length);
        if (patch !== null && !isEmpty && formOf(target) !== formOf(patch)) {
            throw new Error(`"${path}" is ${formOf(target)}, not ${formOf(patch)}. Now it is ${JSON.stringify(target).slice(0, 200)}.`);
        }
        if (patch !== null && ['number', 'boolean'].includes(typeof target) && typeof patch !== typeof target && !LOOSE[path]?.(patch)) {
            throw new Error(`"${path}" is a ${typeof target}, not ${JSON.stringify(patch)}. Now it is ${target}.`);
        }
        if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
        const result = target && typeof target === 'object' && !Array.isArray(target) ? {...target} : {};
        for (const [key, value] of Object.entries(patch)) {
            if (key === '__proto__') throw new Error('Invalid field name');
            if (value === null) {
                if (path !== 'plan' && key in result && isNeeded(key, result[key])) throw new Error(`"${path ? path + '.' + key : key}" cannot be removed. Pass a new value. Now it is ${JSON.stringify(result[key]).slice(0, 200)}.`);
                delete result[key];
            } else result[key] = merge(result[key], value, path ? path + '.' + key : key);
        }
        if (isPoint(target) && !(isPoint(result) && Object.keys(patch).every(key => key in target))) throw new Error(`"${path}" is a point: {"x": number, "y": number} in centimetres.`);
        return result;
    }

    // The path of the first new value that the core has dropped from a record or replaced with its own. Points follow from walls and
    // from each other, and lists from the drawing, so they only have to be there.
    function dropped(patch, before, now, isDerived, path = '') {
        for (const [key, value] of Object.entries(patch)) {
            const was = before?.[key], got = now?.[key];
            if (value === null || !value && got === undefined || isDerived(key, value) || JSON.stringify(value) === JSON.stringify(was)) continue; // the core leaves out zeros
            if (Array.isArray(value) || isPoint(value) || isPoint(was)) {
                if (formOf(got) !== formOf(value)) return path + key;
            } else if (typeof value === 'object') {
                const inner = dropped(value, was, got, isDerived, path + key + '.');
                if (inner) return inner;
            } else if (String(got) !== String(value) && !(Math.abs(got - value) < 0.01)) return path + key;
        }
    }

    function checkKept(name, id, patch, before, now, isDerived) {
        const path = dropped(patch, before, now, isDerived);
        if (!path) return;
        const got = path.split('.').reduce((value, key) => value?.[key], now);
        throw new Error(`The editor did not keep "${path}" of "${id}": ${got === undefined ? `such records of ${name} do not store it` : 'it would be ' + JSON.stringify(got).slice(0, 200)}.`);
    }

    // Fields of an item that the class of the core does not name, because other parts of the editor keep them.
    const ITEM_FIELDS = ['electric_direction', 'fixture_class', 'fixture_color', 'fixture_shutters'];
    const sources = new Map();

    // The editor carries a field that it does not know along without a word, so a misspelled one would look like a success.
    // A field is real when some record of the collection has it or the class of the core reads it.
    function checkFields(name, given, own = {}) {
        if (!sources.has(name)) {
            const example = Object.values(storages()[name])[0], source = [];
            for (let type = name === 'items' ? Item : example?.constructor; type && type !== Function.prototype; type = Object.getPrototypeOf(type)) source.push(type);
            if (source.length) sources.set(name, source.join('\n'));
        }
        const reads = owner => field => /^\w+$/.test(field) && new RegExp(`\\b${owner}\\.${field}\\b`).test(sources.get(name) || '');
        const all = Object.values(project.copy()[name] || {});
        refuseUnknown(`Records of ${name} have`, given, new Set([...Object.keys(own), ...all.flatMap(value => Object.keys(value)), ...(name === 'items' ? ITEM_FIELDS : [])]), reads(name === 'items' ? 'props' : 'this'));
        checkDemount(given);
        const joined = Object.keys(given).find(field => name === 'items' && lineFields().includes(field) && JSON.stringify(given[field]) !== JSON.stringify(own[field]));
        if (joined && own.id) throw new Error(`"${joined}" lists the lines that are joined to "${own.id}". Use connect or delete_objects.`);
        if (name !== 'walls') return;
        const openings = new Set(all.flatMap(({holes}) => Object.values(holes || {})).flatMap(hole => Object.keys(hole)));
        for (const [id, hole] of Object.entries(given.holes || {})) {
            if (!own.holes?.[id]) throw new Error(`Wall "${own.id}" has no opening "${id}". Use add_opening for a new one.`);
            if (!hole) continue;
            refuseUnknown('An opening has', hole, openings, reads('\\w+'));
            checkDemount(hole);
        }
    }

    const lineFields = () => manager_lining.get_all_lining().map(lining => lining.name_object_lines);

    function checkDemount({demount}) {
        if (demount !== undefined && demount !== null && !Number.isInteger(demount)) throw new Error('"demount" is 0 or 1. Use demolish for objects of the existing plan.');
    }

    function refuseUnknown(what, given, known, isReal = () => false) {
        const wrong = Object.keys(given).find(field => !known.has(field) && !isReal(field));
        if (wrong === undefined) return;
        const meant = agentSearch.closest(wrong, known);
        throw new Error(`${what} no field "${wrong}".${meant ? ` Did you mean "${meant}"?` : ''} Known fields: ${[...known].join(', ')}.`);
    }

    // Older plans keep some heights as text.
    const isHeight = value => typeof value === 'string' ? /^\d+(\.\d+)?$/.test(value) : Number.isFinite(value) && value >= 0;

    function checkItem(given) {
        const place = given.over_floor;
        if (place !== undefined) {
            const example = 'Pass {"over_floor": {"value": 90}}: centimetres from the finished floor to the middle of a socket or to the lower edge of a board.';
            if (!place || typeof place !== 'object' || Array.isArray(place)) throw new Error(`"over_floor" is an object. ${example}`);
            const wrong = Object.keys(place).find(key => !['value', 'display', 'from_ceiling', 'vd'].includes(key)); // vd = the default of the core
            if (wrong) throw new Error(`"over_floor" has no field "${wrong}". ${example}`);
            if ('value' in place && !isHeight(place.value)) throw new Error(`${JSON.stringify(place.value)} is not a height. ${example}`);
            if ('display' in place && typeof place.display !== 'boolean') throw new Error('"over_floor.display" is true or false: whether the plan shows the height.');
            const hang = place.from_ceiling;
            if (hang && !(typeof hang.distance === 'number' && hang.distance >= 0 && Object.keys(hang).every(key => ['distance', 'height'].includes(key))) || hang !== undefined && hang !== null && typeof hang !== 'object') {
                throw new Error('"from_ceiling" is {"distance": 30}: the device hangs 30 cm below the ceiling and follows it. null lets it go.');
            }
        }
        const {pc} = given;
        if (pc !== undefined && !(formOf(pc) === 'an object' && Object.entries(pc).every(([axis, value]) => ['x', 'y'].includes(axis) && Number.isFinite(value)))) {
            throw new Error('"pc" is the centre of the object: {"x": number, "y": number} in centimetres.');
        }
    }

    // The devices of a frame as an agent gives them.
    function checkPosts(given) {
        if (!Array.isArray(given) || !given.length || given.some(post => formOf(post) !== 'an object')) {
            throw new Error('"socket_group" is the list of all devices of a frame, left to right: [{"name": "socket"}, {"name": "light_switch"}]. Pass a device that is there already with its "id".');
        }
        const fields = new Set(['id', 'name', 'layer', ...Object.values(ITEMS).flatMap(({props}) => (props.socket_group || []).flatMap(post => Object.keys(post)))]);
        for (const post of given) {
            if (!socketsGroup.is_allow(post.name)) throw new Error(`"${post.name}" cannot be placed in a frame.` + suggest(post.name, other => socketsGroup.is_allow(other)));
            refuseUnknown('A device of a frame has', post, fields);
        }
        if (given.length > socketsGroup.max_count) throw new Error(`A frame holds at most ${socketsGroup.max_count} devices, not ${given.length}.`);
    }

    // The new devices of a frame. A line is joined to the ID of a device, so one with a line has to stay, and keeps its lines
    // whatever the agent says about them.
    function changePosts(given, {id: frame, socket_group: own}) {
        if (!own) throw new Error(`"${frame}" is not a frame of sockets or switches.`);
        checkPosts(given);
        const fields = lineFields(), pick = (post, isWanted) => Object.fromEntries(Object.entries(post).filter(([key]) => isWanted(key)));
        const posts = given.map(post => ({...pick(post, key => !fields.includes(key)), ...pick(own.find(({id}) => id === post.id) || {}, key => fields.includes(key)), id: post.id ?? LIB.id()}));
        for (const {id} of posts) {
            if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new Error(`${JSON.stringify(id)} is not an ID of a post. Leave it out for a new device.`);
            if (posts.filter(post => post.id === id).length > 1) throw new Error(`Two posts have the ID "${id}". Leave the ID out for a new device.`);
        }
        const lines = LINES.flatMap(name => Object.values(storages()[name])), sheet = ({name}) => socketsGroup.types[name].plan;
        for (const old of own) {
            const now = posts.find(({id}) => id === old.id);
            if ((!now || sheet(now) !== sheet(old)) && lines.some(line => `${frame}|s|${old.id}` in (line.items || {}))) {
                throw new Error(`Post "${old.id}" (${toolTitle(old.name)}) has a cable, so it cannot be removed or turned into a device of another kind. Delete the cable first, or pass the post with its "id".`);
            }
        }
        return posts;
    }

    // A height set by an agent must not end up above the ceiling: the cable would be counted up to it.
    function checkHeights(ids) {
        if (!ids.length) return;
        mountingHeights.settle();
        const high = mountingHeights.aboveCeiling().find(({props}) => ids.includes(props.id));
        if (high) throw new Error(`"${high.props.name}" (${toolTitle(high.props.name)}) would be above the ceiling: ${mountingHeights.heightOf(high)} cm from the floor, and the room is ${params.total_height} cm high from slab to ceiling. Pass {"over_floor": {"value": …}} with at most ${round(mountingHeights.highest(high))} cm.`);
    }

    // The catalogue as agentSearch wants it. The Ukrainian title is the one that is printed.
    function catalog() {
        const lines = new Map(lineTools().map(({name, lining}) => [name, lining]));
        return [...new Set([...Object.keys(global_tools), ...lines.keys()])].filter(name => name !== 'socket_group' && kindOf(name)).map(name => {
            const lining = lines.get(name), title = lining?.tools_names?.[name] || global_tools[name]?.title || name;
            return {name, lining, title, titles: [title, global_tools[name]?.title || '', printLanguage.say(title)]};
        });
    }

    function suggest(name, isWanted = () => true) {
        const {found} = agentSearch.find(catalog().filter(entry => isWanted(entry.name)), name || '');
        return name && found.length ? ` Did you mean ${found.slice(0, 3).map(entry => `"${entry.name}" (${entry.title})`).join(', ')}?` : ' Use search_catalog to find names.';
    }

    // Wall-mounted symbols touch the nearest room edge and turn to face the room. "own" is the record of a device that moves:
    // in the middle of a partition both sides are as near, and it stays on its own.
    function snapToWall(p, height, offset, rooms = in_array(plan, ['a', 'b']) ? ROOMS1 : ROOMS2, own) {
        const found = [];
        for (const room of Object.values(rooms)) {
            for (const edge of room.edges || []) {
                const projection = LIB.projection(p, edge);
                const side = edge.room_side || edge.face;
                const distance = projection && LIB.distance(p, projection);
                if (projection && side) found.push({room, edge, projection, side, distance, angle: (LIB.lineAngle(edge) + (side === 'r' ? 180 : 0)) % 360});
            }
        }
        found.sort((a, b) => a.distance - b.distance);
        if (!found.length || found[0].distance > 60) throw new Error(`No room wall within 60 cm of (${p.x}, ${p.y}). This object has to be placed at a wall of a closed room.`);
        const near = found.filter(({distance}) => distance - found[0].distance < 0.5), turn = (a, b) => Math.abs((a - b + 540) % 360 - 180);
        const best = near.find(({room, angle}) => room.id === own?.id_room && turn(angle, own.angle) < 1) || near[0], {angle} = best;
        if (!(best.room.id === own?.id_room && turn(angle, own.angle) < 1) && near.some(other => turn(other.angle, angle) > 179)) {
            throw new Error(`(${round(p.x)}, ${round(p.y)}) is in the middle of a wall, so the object could be on either side of it. Pass a point nearer to the room where it belongs.`);
        }
        return {angle, projection: best.projection, id_room: best.room.id,
            place: size => LIB.pointNearLineEnd(best.edge.p1, best.projection, size / 2 - offset, best.side),
            pc: LIB.pointNearLineEnd(best.edge.p1, best.projection, height / 2 - offset, best.side)};
    }

    // The core moves an item to any place it is told. One that hangs on a wall has to stay on a wall, at its distance
    // from it, or it would vanish from the elevations. A deeper one grows into the room. "before" is its record before the change.
    function keepAtWall(item, before) {
        const scale = ITEMS[item.id].height_k || 1, deeper = (item.height - before.height) * scale / 2;
        const into = degrees => ({x: Math.sin(degrees * Math.PI / 180), y: -Math.cos(degrees * Math.PI / 180)}); // from the wall into the room
        const was = into(before.angle), from = before.projection;
        if (item.pc.x === before.pc.x && item.pc.y === before.pc.y) {
            if (deeper) item.pc = {x: item.pc.x + deeper * was.x, y: item.pc.y + deeper * was.y};
            return;
        }
        if (before.slope_side) throw new Error(`"${item.id}" is on the reveal of an opening. Delete it and place it again.`);
        // The core looks for the wall of a device of the original plan among the rooms before the renovation.
        const rooms = before.plan?.a && Object.keys(ROOMS1).length ? ROOMS1 : ROOMS2;
        const {projection, angle, id_room, pc} = snapToWall(item.pc, item.height * scale, global_tools[item.name].offset || 0, rooms, before);
        const now = into(angle), distance = from && (before.pc.x - from.x) * was.x + (before.pc.y - from.y) * was.y + deeper;
        Object.assign(item, {projection, angle, id_room, pc: from ? {x: projection.x + distance * now.x, y: projection.y + distance * now.y} : pc});
    }

    // What makes a record this very item: its place, its cables, pipes and sensors. Like Item.copy() of the core, a copy leaves them
    // behind, or deleting the copy would delete what belongs to the original.
    const OWN_FIELDS = ['id', 'item_id', 'pc', 'projection', 'angle', 'comment', 'center3d', 'icon_center', 'wall_line', 'polygon', 'edges', 'p1', 'p2', 'p3', 'p4',
        'id_room', 'id_room_zone', 'id_wall', 'id_hole', 'hole_group', 'slope_side', 'id_pillar', 'id_pillar_in', 'id_niche', 'id_ceiling', 'id_micro_room',
        'santeh_parent_id', 'santeh_parent_id_2', 'water_panel_id', 'water_sensors', 'cable_id', 'strip_light_id', 'line_strip_id', 'led_strip_id', 'ventilation_pipe_id', 'point_connection'];
    function withoutOwn(record, fields) {
        const kept = {...record};
        for (const field of [...fields, ...lineFields()]) delete kept[field];
        return kept;
    }

    function createItem({name, x, y, angle = 0, width, height, props = {}}) {
        const settings = global_tools[name];
        if (!settings) throw new Error(`Unknown object "${name}".` + suggest(name, other => kindOf(other) === 'item'));
        checkFields('items', props);
        checkItem(props);
        if (name !== 'socket_group' && props.socket_group) throw new Error('To copy a frame with its devices, pass "socket_group" as the name.');
        width ||= props.width;
        height ||= props.height;
        props = withoutOwn(props, OWN_FIELDS);
        if (props.socket_group) Object.assign(props, {plan: socketsGroup.get_plans(props.socket_group), socket_group: props.socket_group.map(post => ({...withoutOwn(post, ['center']), id: LIB.id()}))});
        const kind = kindOf(name);
        if (kind !== 'item') throw new Error(`"${name}" is not an item. ` + (kind ? `Use ${COMMAND_OF[kind]}.` : 'Use divide_room, demolish, remove_finish or delete_objects.'));
        const size = {width: width || settings.width, height: height || settings.height};
        const onWall = settings.anchor === 'wall';
        const pose = onWall ? snapToWall({x, y}, size.height, settings.offset || 0) : {pc: {x, y}, angle, id_room: roomAt({x, y})?.id};
        const {place, ...placed} = pose;
        const item = new Item({...props, name, ...size, ...placed});
        ITEMS[item.props.id] = item;
        const {width: w, height: h, name: n, plan: sheets, ...given} = props; // from this call, or the core works them out
        checkKept('items', name, given, {}, item.props, agentBridge.isDerived);
        if (place) {
            item.props.pc = place(item.image.bbox().h);
            item.get('points');
        }
        item.draw();
        return item.props.id;
    }

    function resolveEnd(lining, end) {
        if ('x' in end) return {point: {x: end.x, y: end.y}};
        const [owner, post, ...rest] = end.id.split('|s|');
        if (rest.length) throw new Error(`"${end.id}" is not the ID of a post. It looks like "item|s|post".`);
        const target = lining.get_item(end.id) || storages().led_strips[end.id] || LINE_STRIPS[end.id] || STRIPES_LIGHT[end.id] || WARM_FLOORS[end.id];
        if (!target) throw new Error(`No object "${end.id}" to connect.`);
        if (target.props?.name === 'socket_group') {
            const posts = target.props.socket_group, choice = () => posts.map(({id, name}) => `${owner}|s|${id} (${toolTitle(name)})`).join(', ');
            // The core joins a cable to a post that does not exist, and counts its metres.
            if (post !== undefined && !posts.some(({id}) => id === post)) throw new Error(`"${owner}" has no post "${post}". Use one of: ${choice()}.`);
            if (post === undefined && posts.length > 1) throw new Error(`"${end.id}" has several posts. Use one of: ${choice()}.`);
            return {target, id: owner + '|s|' + (post ?? posts[0].id)};
        }
        if (post !== undefined) throw new Error(`"${owner}" is not a frame with posts. Use "${owner}".`);
        if (lining.is_strip(target)) {
            const nodes = Object.keys(target.nodes);
            const node = end.node || nodes[0];
            if (!target.nodes[node]) throw new Error(`Light strip "${end.id}" has no node "${node}". Nodes: ${nodes.join(', ')}.`);
            return {target, id: end.id, node};
        }
        return {target, id: end.id};
    }

    function drawLine(name, path, notices) {
        const lining = lineTools().find(tool => tool.name === name)?.lining;
        if (!lining) throw new Error(`Unknown line type "${name}".` + suggest(name, other => kindOf(other) === 'line'));
        const ends = path.map(end => resolveEnd(lining, end));
        if (name === 'cable' && ends.some(end => end.point)) throw new Error('A light group connects switches and lamps directly. Remove the free points from path.');
        if (name === 'freeline_arrow' && path.length > 2) throw new Error('An arrow is one straight segment. Pass two points.');
        for (const {target} of ends) if (name.startsWith('wire_') && target?.props && wiringLayers.hidden(target.props)) {
            throw new Error('The user has hidden lamps or sockets on the wiring sheet, and hidden objects take no cables. Ask the user to tick "Освещение" and "Розетки" there.');
        }
        window.tool = name;
        const explain = (index, why) => {
            throw new Error(`Cannot draw "${name}" at path[${index}]: ${notices.at(-1) || why}`);
        };
        const isBoard = end => end.target && lining.items_any_connections[lining.get_name_item(end.target)];
        const pointOf = end => end.point || (end.node ? end.target.nodes[end.node].pc : lining.get_point('', end.target, end.id));
        const start = (end, index) => {
            // The core reads the cursor: a new line joins an existing one under it, and boards and boxes
            // take cables at that point of their outline. Without this the line would start wherever
            // the user left the mouse, or fail if it has not moved since the page was loaded.
            mouse.end = {...(isBoard(end) ? outlineAnchor(lining, end, pointOf(ends[index + 1])).point : pointOf(ends[index]))};
            if (end.point) lining.set_source_new_node(end.point, roomAt(end.point)?.id || '');
            else lining.mousedown(end.target, end.id, end.node);
            if (!lining.source_id) explain(index, 'this object cannot start such a line');
        };
        start(ends[0], 0);
        for (let i = 1; i < ends.length; i++) {
            const end = ends[i];
            const before = JSON.stringify(lining.get_trees_from_storage().copy());
            let drawn;
            if (end.point) drawn = lining.mousedown(null, null, null, {center: end.point, id_room: roomAt(end.point)?.id || ''});
            else {
                if (isBoard(end)) lining.target_connect = outlineAnchor(lining, end, lining.source_point).anchor;
                drawn = lining.mousedown(end.target, end.id, end.node);
            }
            if (drawn === false || before === JSON.stringify(lining.get_trees_from_storage().copy())) {
                explain(i, 'the editor rejected this connection (points must be at least 10 cm apart)');
            }
            lining.unselect_source_item();
            if (i < ends.length - 1) start(end.point ? resolveEnd(lining, {id: lining.last_node_id}) : end, i);
        }
    }

    function outlineAnchor(lining, end, from) {
        const outline = lining.get_polygon(end.target);
        let best;
        outline.forEach((corner, i) => {
            const side = LIB.l(corner, outline[(i + 1) % outline.length]);
            const point = LIB.projection(from, side) || LIB.center(side.p1, side.p2);
            const distance = LIB.distance(from, point);
            if (!best || distance < best.distance) {
                best = {distance, point, anchor: {i, d: +(LIB.distance(corner, point) / LIB.distance(side.p1, side.p2)).toFixed(4)}};
            }
        });
        return best;
    }

    function remove(name, id) {
        if (name === 'openings') {
            const owners = Object.values(WALLS).filter(wall => wall.holes?.[id]);
            if (!owners.length) throw new Error(`No opening "${id}".`);
            for (const wall of owners) delete wall.holes[id];
            return;
        }
        if (name === 'room_dividers') {
            const room = Object.values(ROOMS2).find(room => room.delimiters[id]);
            if (!room) throw new Error(`No divider "${id}".`);
            room.removeDelimiter(id);
            room.draw();
            return;
        }
        if (name === 'ceiling_beams') {
            const room = Object.values(ROOMS2).find(room => room.rigels[id]);
            if (!room) throw new Error(`No decorative beam "${id}".`);
            room.rigels[id].delete();
            return;
        }
        if (name === 'rooms2') throw new Error('Rooms come from closed walls. Remove or move walls instead.');
        const target = record(name, id);
        if (LINES.includes(name)) target.deleteFull();
        else if (name === 'walls' || name === 'pillars') target.remove();
        else target.delete();
    }

    const nextPage = (found, offset, limit) => found.length > offset + limit ? {next_offset: offset + limit} : {};

    // ---- reading ----

    define('get_overview', {
        kind: 'read',
        description: 'Start here. Returns the project revision, active sheet, all sheets, object counts, rooms, light groups and ceiling height. Coordinates and sizes in this editor are centimetres, x grows right and y grows down.',
        run(args, bridge) {
            const document = bridge.copy();
            return {
                revision: bridge.revisionOf(document), sheet: bridge.activeSheet(), ceiling_height: params.total_height,
                sheets: [...new Map([...document_sheets()]).entries()].map(([id, title]) => ({id, title})),
                counts: Object.fromEntries(collections.map(name => [name, Object.keys(document[name] || {}).length]).filter(([, count]) => count)),
                rooms: Object.values(document.rooms2).map(room => describe('rooms2', room)),
                ...(!Object.keys(document.rooms2).length && Object.keys(ROOMS1).length && {rooms_note: 'The plan has closed rooms. They get IDs when a sheet after demolition is opened: call show_sheet "create_walls", then get_overview.'}),
                light_groups: Object.values(CABLES).map(group => ({id: group.id, number: group.control_number, color: group.color,
                    keys: group.control_keys, members: group.items})),
                ...(boardModel.all().length && {boards: boardModel.all().map(({id, name, devices, lines}) => ({id, name, devices: devices.length, lines: lines.length}))}),
                saved: window.document.getElementById('local_project').textContent
            };
        }
    });

    function document_sheets() {
        return [...document.querySelectorAll('#groups_navi .groups_navi_item[data-plan]')]
            .map(tab => [tab.dataset.plan, tab.firstChild.textContent.trim()]);
    }

    define('list_objects', {
        kind: 'read',
        description: 'List objects of one collection in short form, with IDs, positions and types. Use get_objects for the full native records.',
        input: {
            collection,
            name: text('Only objects with this catalog name or line type, e.g. "socket_group" or "wire_3_25".'),
            room: text('Only items in this room ID.'),
            limit: {type: 'integer', minimum: 1, maximum: 500, description: 'Default 100.'},
            offset: {type: 'integer', minimum: 0}
        },
        required: ['collection'],
        run({collection, name, room, limit = 100, offset = 0}, bridge) {
            if (room && !ROOMS1[room]) record('rooms2', room);
            const document = bridge.copy();
            const found = Object.values(document[collection] || {}).filter(value =>
                (!name || value.name === name || value.type === name || value.socket_group?.some(post => post.name === name)) && (!room || value.id_room === room));
            return {revision: bridge.revisionOf(document), total: found.length, ...nextPage(found, offset, limit), objects: found.slice(offset, offset + limit).map(value => describe(collection, value))};
        }
    });

    define('get_objects', {
        kind: 'read',
        description: 'Read complete native records, including every field that update_objects can change.',
        input: {collection, ids: list(text('Object ID'), 'Object IDs', {maxItems: 50})},
        required: ['collection', 'ids'],
        run({collection, ids}, bridge) {
            const document = bridge.copy();
            return {revision: bridge.revisionOf(document), objects: ids.map(id => {
                record(collection, id);
                return document[collection][id];
            })};
        }
    });

    define('get_wall_elevations', {
        kind: 'read',
        description: 'Walls of the rooms as seen from inside, with the electrical devices on them: "from_left" is the distance in centimetres from the left corner of the wall to the middle of the device, as on the sheet of elevations; "height" is that of the middle of a socket, a switch, a box or a panel, and of the lower edge of anything else. A column up to the ceiling divides a wall in two.',
        input: {room: text('Only this room ID.')},
        run({room}, bridge) {
            if (room) record('rooms2', room);
            const rooms = Object.values(ROOMS2).filter(({id, polygon}) => polygon && (!room || id === room));
            return {revision: bridge.revisionOf(bridge.copy()), rooms: rooms.map(one => ({
                id: one.id, name: roomName(one), walls: wallElevations.survey(one).map(({length, devices}, index) => ({
                    number: index + 1, length: round(length), devices: devices.map(({item: {props}, at, height}) => ({
                        id: props.id, name: props.name, from_left: round(at), height: round(height),
                        ...(props.socket_group ? {posts: props.socket_group.map(({name}) => name)} : {title: toolTitle(props.name)})
                    }))
                }))
            }))};
        }
    });

    define('search_catalog', {
        kind: 'read',
        description: 'Find everything that can be put on the plan, by Russian or Ukrainian words or by a part of the name; the best matches come first. "command" names the tool that takes the type. "partial" = nothing fits all the words, these fit some. Breakers, RCDs and other devices inside a board are not here, see set_board_devices.',
        input: {
            query: text('Part of the title or name. Omit to list a whole sheet.'),
            sheet: text('Only types used on this sheet, e.g. "sockets", "light", "furniture".'),
            kind: {enum: ['item', 'line', 'finish', 'opening', 'wall', 'pillar', 'beam', 'niche'], description: 'item = furniture, plumbing, devices; line = cables, pipes, light strips; finish = materials of floors, walls and ceilings.'},
            limit: {type: 'integer', minimum: 1, maximum: 200, description: 'Default 40.'},
            offset: {type: 'integer', minimum: 0, description: 'For the next page: "next_offset" of the reply.'}
        },
        run({query = '', sheet, kind, limit = 40, offset = 0}) {
            const wanted = catalog().map(({name, lining, title, titles}) => {
                const tool = global_tools[name] || {}, type = kindOf(name);
                const sheets = lining?.plan ? [rename_plan(lining.plan) || lining.plan] : sheetsOf(tool);
                return {name, titles, reply: {name, title, kind: type, command: COMMAND_OF[type], group: tool.group, sheets,
                    ...(type === 'item' && {at_wall: tool.anchor === 'wall', width: tool.width, height: tool.height})}};
            }).filter(({reply}) => (!kind || reply.kind === kind) && (!sheet || reply.sheets.includes(sheet)));
            const {found, partial} = agentSearch.find(wanted, query);
            return {total: found.length, ...nextPage(found, offset, limit), ...(partial && {partial}), types: found.slice(offset, offset + limit).map(({reply}) => reply)};
        }
    });

    define('get_quantities', {
        kind: 'read',
        description: 'Quantity take-off: items by type, sockets, switches and frames, lengths of every cable and pipe type in metres, and finishes of rooms (areas of floors and ceilings, running metres along walls). For power cables, and for warm floor cables up to the thermostat, length_with_lifting_m is the calculated length and length_with_reserve_m adds the reserve of the project.',
        run() {
            manager_lining.project_update_length();
            const items = {};
            for (const {props} of Object.values(ITEMS)) {
                for (const name of props.socket_group?.map(post => post.name) || [props.name]) {
                    (items[name] ||= {name, title: toolTitle(name), count: 0}).count++;
                }
            }
            const lines = {};
            for (const name of LINES) {
                if (name === 'cables' || name === 'freelines') continue;
                for (const line of Object.values(storages()[name])) {
                    const row = lines[name + ':' + line.type] ||= {collection: name, type: line.type, title: line.getLining().tools_names?.[line.type] || toolTitle(line.type), count: 0, length_on_plan_m: 0};
                    row.count++;
                    row.length_on_plan_m = round(row.length_on_plan_m + line.length);
                    const full = name === 'cables_socket' ? line.length_cables + line.length_lifting : name === 'cables_warm_floor' && mountingHeights.warmFloorLength(line).full;
                    if (full !== false) row.length_with_lifting_m = round((row.length_with_lifting_m || 0) + full);
                }
            }
            for (const row of Object.values(lines)) {
                if (row.length_with_lifting_m !== undefined) row.length_with_reserve_m = round(wiringLayers.withReserve(row.length_with_lifting_m));
            }
            const {sockets, switches, frames} = window.getEquipmentSummary();
            const finishes = Object.values(ROOMS2).map(room => ({room: room.id, name: roomName(room), ...finishesOf(room)})).filter(room => Object.keys(room).length > 2);
            return {items: Object.values(items), lines: Object.values(lines), cable_reserve_percent: wiringLayers.reserve, equipment: {sockets, switches, frames}, finishes};
        }
    });

    // ---- what is on screen ----

    define('show_sheet', {
        kind: 'view',
        description: 'Open a sheet in the editor, e.g. "light" or "cables".',
        input: {sheet: text('Sheet ID from get_overview.')},
        required: ['sheet'],
        async run({sheet}, bridge) {
            await bridge.showSheet(sheet);
            return {sheet: bridge.activeSheet()};
        }
    });

    define('get_image', {
        kind: 'view',
        description: 'Render the drawing as a PNG. Use it to check the result of an edit. The editor stays on the requested sheet.',
        input: {
            sheet: text('Sheet to render. Defaults to the open one.'),
            region: object({x: {type: 'number'}, y: {type: 'number'}, width: {type: 'number', exclusiveMinimum: 0}, height: {type: 'number', exclusiveMinimum: 0}},
                ['x', 'y', 'width', 'height'], 'Part of the plan in centimetres. Defaults to the whole plan.'),
            pixels: {type: 'integer', minimum: 200, maximum: 2400, description: 'Longest side of the image. Default 1400.'}
        },
        async run({sheet, region, pixels = 1400}, bridge) {
            if (sheet) await bridge.showSheet(sheet);
            if (!region) {
                const {center, width, height} = project.get('props');
                if (!Number.isFinite(center?.x) || !Number.isFinite(width)) throw new Error('The plan has no walls yet. Pass a region to render an empty area.');
                region = {x: center.x - width / 2 - 80, y: center.y - height / 2 - 80, width: width + 160, height: height + 160};
            }
            let png;
            grid.hide();
            try {
                png = await svgAsPngUri(document.getElementById('main_svg'), {
                    left: region.x, top: region.y, width: region.width, height: region.height, backgroundColor: '#ffffff',
                    scale: pixels / Math.max(region.width, region.height) / (window.devicePixelRatio || 1)
                });
            } finally {
                grid.show();
            }
            return {image: png.slice(png.indexOf(',') + 1), sheet: bridge.activeSheet(), region};
        }
    });

    define('history', {
        kind: 'view',
        destructive: true,
        description: 'Undo or redo one step of the history shared with the user. Each agent edit is one step. A step that no agent has made in this tab is left alone unless "users_step" is true.',
        input: {
            direction: {enum: ['undo', 'redo']}, revision: {type: 'string', description: 'Revision from the latest read or edit of this project.'},
            users_step: {type: 'boolean', description: 'Undo or redo a change of the user too. Ask the user first.'}
        },
        required: ['direction', 'revision'],
        async run({direction, revision, users_step}, bridge) {
            bridge.assertCurrent(revision);
            // Opening a sheet is a step of its own. Find the one that changed the drawing before anything moves.
            const delta = direction === 'undo' ? -1 : 1, stateOf = number => JSON.parse(storage[number] || '{}');
            let target = copy_counter, from, to = stateOf(target);
            do {
                target += delta;
                [from, to] = [to, stateOf(target)];
                if (!to.walls || target > copy_counter_max_value) throw new Error(`Nothing to ${direction}.`);
            } while (from.plan !== to.plan && drawn(from) === drawn(to));
            if (!users_step && !bridge.isAgentStep(direction === 'undo' ? target + 1 : target)) {
                throw new Error(`Nothing was changed: the step to ${direction} was not made by an agent in this tab, so it may be the work of the user. Ask the user, then pass "users_step": true.`);
            }
            while (copy_counter !== target) {
                const button = document.querySelector('.footer_bar_tool.' + direction + '.available');
                if (!button) throw new Error(`Nothing to ${direction}.`);
                button.click();
                await bridge.settled();
            }
            return {direction, sheet: bridge.activeSheet()};
        }
    });

    // What the user has drawn, without the fields each sheet recalculates.
    function drawn(state) {
        return JSON.stringify([state.boards, collections.map(name => Object.values(state[name] || {}).map(value => describe(name, value)))]);
    }

    // ---- building ----

    const PARTITIONS = {wall_create_pgb: 'pgb', wall_create_blocks: 'blocks', wall_create_bricks: 'bricks', wall_create_gypsum: 'gypsum', wall_create_glass: 'glass', wall_create_bar: 'bar'};
    define('add_walls', {
        kind: 'edit',
        description: 'Draw walls by their centre lines. Give touching walls the same end point to join them, or end a wall on the centre line of another one. Rooms appear once walls form a closed loop.',
        input: {
            walls: list(object({
                p1: point('Start'), p2: point('End'), depth: number('Thickness. Default 10.', {minimum: 1, maximum: 200}),
                height: number('Height. Defaults to the ceiling height.', {minimum: 10, maximum: 2000})
            }, ['p1', 'p2']), 'Walls to add'),
            stage: {enum: ['existing', 'new'], description: 'existing = original plan ("init", default), new = partition to be built ("create_walls").'},
            type: {enum: ['wall', 'balcony', ...Object.keys(PARTITIONS)], description: 'balcony = balcony parapet, existing only. wall_create_* = material of a new partition, default wall_create_gypsum.'}
        },
        required: ['walls'],
        sheet: ({stage}) => stage === 'new' ? 'create_walls' : 'init',
        run({walls, stage, type}, bridge) {
            const isNew = stage === 'new';
            if (type && isNew !== type in PARTITIONS) throw new Error(`"${type}" does not match the stage. Materials need stage "new".`);
            const document = bridge.copy();
            const kind = {role: type === 'balcony' ? 'balcony' : 'wall', material: isNew ? PARTITIONS[type || 'wall_create_gypsum'] : 'none'};
            const ids = walls.map(({p1, p2, depth = 10, height = params.total_height}) => {
                if (LIB.distance(p1, p2) <= 3) throw new Error('A wall must be longer than 3 cm.');
                const id = LIB.id();
                document.walls[id] = {id, plan, ...kind, depth, height, p1, p2, holes: {}};
                return id;
            });
            for (const id of ids) {
                for (const other of Object.values(document.walls)) {
                    if (other.id === id) continue;
                    stopAtFace(document.walls[id], other);
                    stopAtFace(other, document.walls[id]);
                }
            }
            bridge.restore(document);
            return {ids};
        }
    });

    // The editor joins a T-junction at the face of the crossed wall. Move an end that lies inside it there.
    function stopAtFace(wall, host) {
        const length = LIB.distance(host.p1, host.p2);
        const ux = (host.p2.x - host.p1.x) / length, uy = (host.p2.y - host.p1.y) / length;
        for (const [end, other] of [['p1', 'p2'], ['p2', 'p1']]) {
            const p = wall[end], q = wall[other];
            const side = r => (r.x - host.p1.x) * uy - (r.y - host.p1.y) * ux;
            const along = (p.x - host.p1.x) * ux + (p.y - host.p1.y) * uy;
            const from = side(p), slope = side(q) - from;
            if (Math.abs(from) >= host.depth / 2 || along <= host.depth / 2 || along >= length - host.depth / 2 || Math.abs(side(q)) <= host.depth / 2) continue;
            const t = (Math.sign(side(q)) * host.depth / 2 - from) / slope;
            wall[end] = {x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y)};
        }
    }

    // Catalog name → native type and the direction the editor gives it by default.
    const OPENINGS = {
        doorway: ['doorway', 'n'], door: ['single', 'r-l'], door_double: ['double', 'r'], door_coupe: ['door_coupe', 'r-l'],
        door_coupe_double: ['door_coupe_double', 'r'], door_penal: ['door_penal', 'r'], door_penal_double: ['door_penal_double', 'r'],
        door_roto: ['door_roto', 'r-l'], door_roto_double: ['door_roto_double', 'r'], door_book: ['door_book', 'r-l'],
        door_book_double: ['door_book_double', 'r'], door_bellows: ['door_bellows', 'r-l'], door_glass: ['door_glass', 'r-l'],
        door_garage: ['door_garage', 'r'], door_system_x2: ['door_system_x2', 'r-l'], door_system_x3: ['door_system_x3', 'r-l'],
        door_system_x4: ['door_system_x4', 'r'], door_system_penal_x2: ['door_system_penal_x2', 'r-l'],
        door_system_penal_x3: ['door_system_penal_x3', 'r-l'], door_system_penal_x4: ['door_system_penal_x4', 'r'],
        window: ['window', 'r'], window_balcony: ['windoor', 'r-l'], french_window: ['french_window', 'r'],
        french_window_coupe: ['french_window_coupe', 'r-l'], french_window_double: ['french_window_double', 'r'], ventilation_hole: ['ventHole']
    };
    // Sliding systems set their own place across the wall.
    const CENTRED = /^(doorway|door_penal|door_system)/;

    function newHole(name, wall, {distance, width, height, floor_height, opening}) {
        const [type, direction] = OPENINGS[name];
        const size = defs[type] || defs[name] || defs.door;
        if (type === 'windoor' && opening && !opening.includes('-')) throw new Error('A balcony block opens one of: l-l, l-r, r-l, r-r.');
        const hole = {id: LIB.id(), plan, type, p1d: distance};
        if (type === 'ventHole') return {...hole, width: width || size.width, height: height || size.height};
        hole.opening = opening || direction;
        if (type === 'windoor') {
            const door = size.door_width;
            const total = width || size.window_width + door;
            if (total < door + size.window.width_min) throw new Error(`A balcony block has to be at least ${door + size.window.width_min} cm wide.`);
            return {...hole, group: 'windows', width: total, window_width: total - door, window_height: size.window_height, door_width: door,
                door_height: height || size.door_height, floor_height: floor_height ?? size.floor_height, door_position: hole.opening.at(-1), depth: size.depth, slopes: size.slopes};
        }
        if (/window/.test(type)) return {...hole, group: 'windows', width: width || size.width, height: height || size.height, depth: size.depth,
            floor_height: floor_height ?? size.floor_height, slopes: size.slopes};
        return {...hole, group: 'doors', width: width || size.width || defs.door.width, height: height || (type === 'door_garage' && size.height) || defs.door.height, depth: defs.door.depth,
            ...(!CENTRED.test(type) && {position: 'r', offset: wall.depth / 2 - defs.door.depth / 2})};
    }

    define('add_opening', {
        kind: 'edit',
        description: 'Put a door, doorway, window, balcony block or ventilation hole into a wall. An opening higher than the ceiling is cut to it.',
        input: {
            wall: text('Wall ID'), type: {enum: Object.keys(OPENINGS)},
            distance: number('Distance from p1 of the wall to the centre of the opening.', {minimum: 0}),
            width: number('Defaults to the size the editor uses for this type.', {minimum: 10, maximum: 1000}),
            height: number('Opening height.', {minimum: 10, maximum: 1000}),
            floor_height: number('Window sill height.', {minimum: 0, maximum: 1000}),
            opening: {enum: ['l', 'r', 'l-l', 'l-r', 'r-l', 'r-r'], description: 'Which way it opens. Single doors take two letters, double doors one.'}
        },
        required: ['wall', 'type', 'distance'],
        sheet: ({wall}) => record('walls', wall).plan === 'c' ? 'create_walls' : 'init',
        run({wall: wallId, type, ...options}, bridge) {
            const wall = record('walls', wallId);
            const hole = newHole(type, wall, options), document = bridge.copy();
            const overlap = Object.values(wall.holes || {}).find(other => Math.abs(other.p1d - hole.p1d) < (other.width + hole.width) / 2);
            if (overlap) throw new Error(`The opening overlaps "${overlap.id}".`);
            placeHole(wall, hole);
            mountingHeights.fitOpenings({holes: [hole]});
            (document.walls[wallId].holes ||= {})[hole.id] = hole;
            bridge.restore(document);
            if (!WALLS[wallId].holes[hole.id]) throw new Error('The editor rejected this opening.');
            return {id: hole.id};
        }
    });

    define('add_pillar', {
        kind: 'edit',
        sheet: ({type}) => type === 'gypsum_box' ? 'create_walls' : 'init',
        description: 'Add a load-bearing column, or a plasterboard box that hides pipes.',
        input: {
            type: {enum: ['pillar', 'gypsum_box'], description: 'Default pillar.'}, point: point('Centre'),
            width: number('Default 20, box 70', {minimum: 10, maximum: 2000}), height: number('Depth on the plan. Default 20', {minimum: 10, maximum: 600}), angle: number('Degrees')
        },
        required: ['point'],
        run({type = 'pillar', point: pc, width = defs[type].width, height = defs[type].height, angle = 0}) {
            const id = LIB.id();
            PILLARS[id] = new Pillar({id, role: type === 'pillar' ? 'pillar' : 'gypsum', pc, width, height, angle});
            return {id};
        }
    });

    define('add_beam', {
        kind: 'edit',
        sheet: ({type}) => type === 'ceiling_rigel' ? 'ceiling' : 'init',
        description: 'Add a beam: a structural one (rigel), or a decorative one on the finished ceiling of a room (ceiling_rigel).',
        input: {
            type: {enum: ['rigel', 'ceiling_rigel'], description: 'Default rigel.'}, p1: point('Start'), p2: point('End'),
            width: number('Width on the plan. Default 30, decorative 10.', {minimum: 10, maximum: 100}), height: number('How far a rigel hangs down. Default 30.', {minimum: 10, maximum: 100})
        },
        required: ['p1', 'p2'],
        run({type = 'rigel', p1, p2, width, height = defs.rigel.height}) {
            const id = LIB.id();
            if (type === 'rigel') {
                RIGELS[id] = new Rigel({id, p1, p2, height, depth: width || defs.rigel.depth});
                return {id};
            }
            const room = roomAt(LIB.center(p1, p2));
            if (!room) throw new Error('A decorative beam has to lie inside a room.');
            room.rigels[id] = new CeilingRigel({id, id_room: room.id, p1, p2, width: width || defs.ceiling_rigel.width});
            return {id, room: room.id};
        }
    });

    define('add_items', {
        kind: 'edit',
        description: 'Place catalog objects: furniture, plumbing, sockets, switches, lamps, boards, radiators. Objects with at_wall snap to the nearest room wall and turn by themselves. All items must belong to the same sheet. Combine sockets in one frame with "posts".',
        input: {
            items: list(object({
                name: text('Name from search_catalog'), x: {type: 'number'}, y: {type: 'number'}, angle: number('Degrees, for free-standing objects.'),
                width: number('Overrides the catalog size.', {exclusiveMinimum: 0}), height: number('Depth on the plan.', {exclusiveMinimum: 0}),
                posts: list(text('Socket or switch name'), 'Further sockets or switches in the same frame, left to right.', {maxItems: 5}),
                props: {type: 'object', description: 'Other native fields, as seen in get_objects, e.g. {"over_floor": {"value": 110}} = mounting height. A whole record makes a copy without its cables; its place and angle come from this call.'}
            }, ['name', 'x', 'y']), 'Objects to place'),
            sheet: text('Sheet to place them on. Defaults to the first sheet of the catalog type.')
        },
        required: ['items'],
        sheet({items, sheet}, bridge) {
            const options = items.map(({name, props, posts = []}) => {
                if (!global_tools[name]) throw new Error(`Unknown object "${name}".` + suggest(name, other => kindOf(other) === 'item'));
                if (name !== 'socket_group') return sheetsOf(global_tools[name]);
                if (!props?.socket_group) throw new Error('A frame is made of its devices: pass the first one as "name", e.g. "socket", and the others as "posts".');
                const devices = Array.isArray(props.socket_group) ? [...props.socket_group, ...posts.map(name => ({name}))] : props.socket_group;
                checkPosts(devices);
                return Object.keys(socketsGroup.get_plans(devices));
            });
            const fits = id => options.every(sheets => sheets.includes(id));
            const places = () => 'They belong to: ' + [...new Set(items.map(({name}, i) => `${name} – ${options[i].join(', ')}`))].join('; ') + '.';
            if (sheet) {
                if (!fits(sheet)) throw new Error(`These objects are not available on "${sheet}". ${places()}`);
                return sheet;
            }
            if (fits(bridge.activeSheet())) return bridge.activeSheet();
            const common = options[0].find(fits);
            if (!common) throw new Error(`These objects have no sheet in common. Add them in separate calls. ${places()}`);
            return common;
        },
        run({items}) {
            const ids = items.map(({posts = [], ...entry}) => {
                const id = createItem(entry);
                if (!posts.length) return id;
                const item = ITEMS[id];
                if (item.props.name !== 'socket_group') throw new Error(`"${entry.name}" cannot share a frame.`);
                checkPosts([...item.props.socket_group, ...posts.map(name => ({name}))]);
                for (const name of posts) {
                    item.props.socket_group.push({name, id: LIB.id()});
                    item.props.plan[socketsGroup.types[name].plan] = 1;
                }
                item.erase();
                item.removeImages();
                ITEMS[id] = new Item(item.props);
                return id;
            });
            checkHeights(ids);
            return {ids};
        }
    });

    define('connect', {
        kind: 'edit',
        description: 'Draw a cable, pipe, duct or light strip through a path. A path entry is an existing object ({id}), or a free point ({x, y}) where the line bends. Use type "cable" to assign a lamp to a switch: path = [switch post, lamp]. A power cable from a board to a socket: type "wire_3_25", path = [board, bends…, socket post].',
        input: {
            type: text('Line type from search_catalog, kind "line".'),
            path: list({anyOf: [
                object({id: text('Object ID. For sockets and switches use the post ID from list_objects ("item|s|post").'), node: text('Node of a light strip')}, ['id']),
                point('Free point')
            ]}, 'Two or more ends and bends', {minItems: 2})
        },
        required: ['type', 'path'],
        sheet({type}, bridge) {
            const lining = lineTools().find(tool => tool.name === type)?.lining;
            if (!lining) throw new Error(`Unknown line type "${type}".` + suggest(type, other => kindOf(other) === 'line'));
            return lining.plan ? rename_plan(lining.plan) || lining.plan : bridge.activeSheet();
        },
        run({type, path}, bridge, notices) {
            drawLine(type, path, notices);
        }
    });

    define('add_note', {
        kind: 'edit',
        description: 'Add a text comment or a dimension line to the open sheet.',
        input: {text: text('Comment text'), point: point('Where the comment points to'), from: point('Start of the dimension line'), to: point('End of the dimension line')},
        run({text: value, point: p, from, to}) {
            if (value && p) {
                const comment = new Comment({p, pc: {x: p.x + 40, y: p.y - 40}, text: value, label: 'free', plan, plan_, prs: {}});
                COMMENTS[comment.id] = comment;
                comment.draw();
                return {id: comment.id};
            }
            if (from && to) {
                const ruler = new Ruler({p1: from, p2: to, plan, plan_});
                RULERS.push(ruler);
                return {id: ruler.id};
            }
            throw new Error('Pass text and point for a comment, or from and to for a dimension line.');
        }
    });

    // ---- changing ----

    define('update_objects', {
        kind: 'edit',
        destructive: true,
        description: 'Change fields of existing objects of any collection with a JSON merge patch: given fields replace, null removes. Read the records with get_objects first. Openings are in walls: {"holes": {"<id>": {"width": 90, "p1d": 120}}}. Move an item by its "pc"; one that hangs on a wall snaps to the wall nearest to that point, at most 60 cm away. Mounting height: {"over_floor": {"value": 90}}, in centimetres from the finished floor; "height" of an item is its depth on the plan.',
        input: {
            collection,
            changes: list(object({id: text('Object ID'), set: {type: 'object', description: 'Merge patch for the native record'}}, ['id', 'set']), 'Changes, applied together')
        },
        required: ['collection', 'changes'],
        run({collection, changes}, bridge) {
            const document = bridge.copy(), originals = [];
            for (const {id, set} of changes) {
                record(collection, id);
                if ('id' in set) throw new Error('IDs cannot be changed.');
                if (originals.some(([other]) => other === id)) throw new Error(`"${id}" is listed twice. Put all its fields into one change.`);
                const before = document[collection][id];
                checkFields(collection, set, before);
                if (collection === 'items') checkItem(set);
                if (collection === 'items' && 'socket_group' in set) set.socket_group = changePosts(set.socket_group, before);
                const value = document[collection][id] = merge(before, set);
                originals.push([id, set, before]);
                if (collection === 'items') {
                    if (set.socket_group) value.plan = Object.fromEntries(Object.keys(socketsGroup.get_plans(set.socket_group)).map(sheet => [sheet, before.plan[sheet] ?? 1]));
                    if (!Object.keys(value.plan).length) throw new Error(`"${id}" has to stay on one sheet at least, or nobody would see it. Use delete_objects to remove it.`);
                    // Furniture whose saved centre is not where it stands is "repaired" by the core: it slides off by the difference.
                    delete value.center3d;
                    if (set.name && set.name !== before.name && (!global_tools[set.name] || kindOf(set.name) !== 'item' || [set.name, before.name].includes('socket_group'))) throw new Error(`"${before.name}" cannot become "${set.name}". Delete the object and add another one.`);
                    if (global_tools[value.name]?.anchor === 'wall') keepAtWall(value, before);
                }
                // The core draws a light group with the tool "cable", but keeps its type as "light".
                if (LINES.includes(collection) && set.type && set.type !== before.type && (collection === 'cables' || !storages()[collection][id].getLining().tools.includes(set.type))) throw new Error(`"${set.type}" is not a type of ${collection}.` + suggest(set.type, other => kindOf(other) === 'line'));
                for (const hole of Object.values(value.holes || {})) if (set.holes?.[hole.id]) placeHole(value, hole);
            }
            bridge.restore(document);
            const lost = changes.filter(({id}) => !storages()[collection][id]).map(({id}) => id);
            if (lost.length) throw new Error(`The editor rejected the new values of ${lost.join(', ')}.`);
            const records = bridge.copy()[collection];
            // The rooms of the original plan get new IDs with every drawing.
            for (const [id, {id_room, ...set}, before] of originals) checkKept(collection, id, before.plan?.a || id_room === undefined ? set : {...set, id_room}, before, records[id], bridge.isDerived);
            if (collection === 'items') checkHeights(changes.filter(({set}) => set.over_floor).map(({id}) => id));
        }
    });

    // Stored end points of an opening have to agree with its distance and width.
    function placeHole(wall, hole) {
        const length = LIB.distance(wall.p1, wall.p2);
        if (hole.p1d - hole.width / 2 < 0 || hole.p1d + hole.width / 2 > length) throw new Error(`Opening "${hole.id}" does not fit into its ${round(length)} cm wall.`);
        const at = distance => ({x: wall.p1.x + (wall.p2.x - wall.p1.x) * distance / length, y: wall.p1.y + (wall.p2.y - wall.p1.y) * distance / length});
        Object.assign(hole, {pc: at(hole.p1d), p1: at(hole.p1d - hole.width / 2), p2: at(hole.p1d + hole.width / 2)});
    }

    define('delete_objects', {
        kind: 'edit',
        destructive: true,
        description: 'Delete objects. Lines attached to a deleted item and items mounted on a deleted wall go with it. The reply lists everything removed.',
        input: {
            collection: {enum: ['openings', 'room_dividers', 'ceiling_beams', ...collections.filter(name => name !== 'rooms2')], description: 'openings = doors and windows, room_dividers = lines of divide_room, ceiling_beams = ceiling_rigel of add_beam.'},
            ids: list(text('Object ID'), 'IDs to delete')
        },
        required: ['collection', 'ids'],
        run({collection, ids}) {
            for (const id of ids) remove(collection, id);
        }
    });

    define('set_room', {
        kind: 'edit',
        sheet: 'rooms',
        description: 'Name a room.',
        input: {room: text('Room ID'), name: text('New name'), zone: text('Zone ID, when the room is divided.')},
        required: ['room', 'name'],
        run({room: id, name, zone: zoneId}) {
            const room = record('rooms2', id);
            const zone = zoneId ? room.zones.find(zone => zone.id === zoneId) : room.zones[0];
            if (!zone) throw new Error('This room has no such zone.');
            zone.name = name;
            room.drawZoneLegends();
        }
    });

    // ---- finishes ----

    // Where a room keeps the finish of its floor and ceiling regions on each sheet.
    const REGIONS = {
        rooms: {list: 'zones'}, floor: {list: 'floors', field: 'cover'}, hydroisolation: {list: 'hydroisolations', field: 'cover'},
        ceiling: {list: 'ceilings', field: 'material'}, shtukaturka: {list: 'plasters_ceilings', field: 'type'}, styazhka: {list: 'caps', field: 'type'}
    };
    const FINISH_SHEETS = ['floor', 'walls', 'ceiling', 'hydroisolation', 'isolation', 'shtukaturka', 'styazhka', 'warm_floor'];
    const wallFinish = name => ['wall_elements', 'molding'].includes(global_tools[name]?.group);
    const wallLining = sheet => manager_lining.get_all_decor_lining().find(lining => lining.plan === rename_plan(sheet));

    function finishesOf(room) {
        const found = {};
        for (const [sheet, {list, field}] of Object.entries(REGIONS)) {
            if (!field) continue;
            const regions = (room[list] || []).filter(region => region.exist);
            if (regions.length) found[sheet] = regions.map(region => ({at: position(get_point_in_polygon(region.polygon, {w: 10, h: 10})), type: region[field] || (region.finish ? 'cap_finish' : undefined), area_m2: LIB.polygonArea(region.polygon), width: region.width || undefined, height: (sheet === 'ceiling' ? region.level : region.height) || undefined}));
        }
        for (const lining of manager_lining.get_all_decor_lining()) {
            const faces = (room[lining.name_object_decor] || []).flatMap(face => face.exist ? Object.values(face.parts || {}) : []);
            const lengths = {};
            for (const part of faces) if (part.line) lengths[part.type] = round((lengths[part.type] || 0) + LIB.distance(part.line.p1, part.line.p2) / 100);
            const sheet = rename_plan(lining.plan) || lining.plan;
            if (faces.length) found[sheet === 'ceiling' || sheet === 'floor' ? sheet + '_molding_m' : sheet + '_faces_m'] = lengths;
        }
        return Object.keys(found).length ? found : undefined;
    }

    // Faces of the walls of a room as the open sheet sees them, optionally only those of given walls.
    function wallFaces(room, lining, walls) {
        const faces = (room.demolines || []).map((face, index) => ({face, index}))
            .filter(({face, index}) => room[lining.name_object_decor]?.[index] && !in_array(face.material, lining.skip_materials) && LIB.lineLength(face) >= max_length_wall_decor);
        if (!walls) return faces;
        const chosen = walls.flatMap(id => {
            const wall = record('walls', id), from = wall.p1, to = wall.p2;
            const own = faces.filter(({face}) => Math.abs(Math.sin((LIB.lineAngle(face) - LIB.lineAngle(LIB.l(from, to))) * Math.PI / 180)) < 0.05 &&
                LIB.projection(LIB.center(face.p1, face.p2), LIB.l(from, to)) &&
                LIB.distance(LIB.center(face.p1, face.p2), LIB.projection(LIB.center(face.p1, face.p2), LIB.l(from, to))) <= wall.depth / 2 + 5);
            if (!own.length) throw new Error(`Wall "${id}" has no face in this room.`);
            return own;
        });
        return [...new Set(chosen)];
    }

    function clearFace(room, lining, index) {
        const faces = room[lining.name_object_decor];
        if (!faces[index].exist) return false;
        for (const part of Object.values(faces[index].parts || {})) part.delete(false);
        faces[index] = {exist: false};
        return true;
    }

    // Regions without a finish have no lasting ID, so a region is chosen by a point inside it.
    function regionsOf(room, sheet, at) {
        const regions = room[REGIONS[sheet].list].filter(region => region.polygon && (!at || LIB.isPointOverPolygon(at, region.polygon)));
        if (!regions.length) throw new Error('The point is not inside this room.');
        return regions;
    }

    define('set_finish', {
        kind: 'edit',
        description: 'Finish a room: floor covering, screed, waterproofing, wall covering, plaster, insulation, ceiling, skirting or moulding. "type" is a search_catalog name of kind "finish" and decides the sheet. Replaces the finish that is there.',
        input: {
            room: text('Room ID from get_overview'), type: text('Finish name, e.g. "laminate", "paint_wall", "stretch_ceiling"'),
            walls: list(text('Wall ID'), 'For finishes of walls: only the faces of these walls. Default: the whole room.'),
            at: point('For floors and ceilings of a divided room: a point inside the region to finish. Default: all regions.'),
            width: number('Tile or board width.', {exclusiveMinimum: 0}), height: number('Tile or board length, thickness of a screed, drop of a ceiling.', {exclusiveMinimum: 0})
        },
        required: ['room', 'type'],
        sheet({type}) {
            if (!global_tools[type] || kindOf(type) !== 'finish') throw new Error(`"${type}" is not a finish. Use search_catalog with kind "finish".`);
            return sheetsOf(global_tools[type])[0];
        },
        run({room: id, type, walls, at, width, height}, bridge) {
            const room = record('rooms2', id), settings = global_tools[type], sheet = bridge.activeSheet();
            if (wallFinish(type)) {
                if (at) throw new Error(`"${type}" goes on walls. Use "walls" instead of "at".`);
                const lining = wallLining(sheet);
                const faces = wallFaces(room, lining, walls);
                if (!faces.length) throw new Error('This room has no walls that can take this finish.');
                window.tool = type;
                window.tool_group = settings.group;
                for (const {face, index} of faces) {
                    clearFace(room, lining, index);
                    lining.create_line(face.p1, face.p2, face, id, 1, index, settings.stroke_color, 'full');
                }
                const done = faces.filter(({index}) => room[lining.name_object_decor][index].exist).length;
                if (!done) throw new Error('The editor rejected this finish.');
                return {walls_finished: done};
            }
            if (walls) throw new Error(`"${type}" covers a floor or a ceiling. Leave "walls" out.`);
            const regions = regionsOf(room, sheet, at);
            for (const region of regions) {
                region.exist = true;
                if (sheet === 'styazhka') {
                    if (type === 'cap_finish') region.finish = 1;
                    else Object.assign(region, {type, height: height || region.height || 8});
                } else if (sheet === 'ceiling') {
                    setCeiling(region, type, settings, {width, height});
                } else {
                    region[REGIONS[sheet].field] = type;
                    if (sheet === 'floor') Object.assign(region, {type_laying: settings.type_laying, width: width || settings.width || region.width, height: height || settings.height || region.height});
                }
            }
            room.draw();
            return {regions_finished: regions.length};
        }
    });

    function setCeiling(ceiling, type, settings, {width, height}) {
        if (ceiling.is_class && ceiling.material === 'armstrong_ceiling') ceiling.deleteItems();
        for (const key of ['offset', 'radius', 'material2', 'anchor', 'angle', 'custom_angle', 'type_laying']) delete ceiling[key];
        if (type === 'complex_ceiling') {
            if (LIB.polygonArea(ceiling.polygon) < 4) throw new Error('A two-level ceiling needs a region of at least 4 m². Beams divide a ceiling into regions; choose a larger one with "at".');
            Object.assign(ceiling, {complex: true, ...defs.complex_ceiling, level: 15, level2: 7.5, material: 'gypsum_ceiling', material2: 'stretch_ceiling', type: 'closed'});
            return;
        }
        const flat = ['paint_ceiling', 'whitewash_ceiling'].includes(type);
        Object.assign(ceiling, {complex: false, material: type, level: flat ? 0 : height || ceiling.level || 7.5});
        if (type === 'armstrong_ceiling') Object.assign(ceiling, {width: width || settings.width, height: settings.height, type_laying: settings.type_laying});
        if (!['stretch_ceiling', 'stretch_ceiling_tissue', 'gypsum_ceiling'].includes(type)) ceiling.profile = 'standard';
        if (flat) {
            for (const niche of ceiling.niches || []) COMMENTS[niche.comment_id]?.delete();
            ceiling.niches = [];
        }
    }

    define('remove_finish', {
        kind: 'edit',
        destructive: true,
        description: 'Remove the finish of a room on one sheet: everything, only given walls, or only one region.',
        input: {
            room: text('Room ID'), sheet: {enum: FINISH_SHEETS, description: 'shtukaturka = plaster, styazhka = screed, isolation = wall insulation.'},
            walls: list(text('Wall ID'), 'Only the faces of these walls.'), at: point('Only the floor or ceiling region with this point.')
        },
        required: ['room', 'sheet'],
        sheet: ({sheet}) => sheet,
        run({room: id, sheet, walls, at}) {
            const room = record('rooms2', id), lining = wallLining(sheet);
            let removed = 0;
            if (lining && !at) {
                for (const {index} of wallFaces(room, lining, walls)) {
                    if (clearFace(room, lining, index)) removed++;
                }
            }
            if (REGIONS[sheet] && !walls) {
                for (const item of regionsOf(room, sheet, at)) {
                    if (!item.exist) continue;
                    const index = room[REGIONS[sheet].list].indexOf(item);
                    item.delete();
                    // The core drops fields it needs when it redraws the other regions of a divided ceiling.
                    if (sheet === 'ceiling') {
                        const edges = LIB.polygonEdges(item.polygon);
                        room.ceilings[index] = {id: LIB.id(), exist: false, polygon: item.polygon, edges, niches: edges.map(() => ({exist: false, id: LIB.id()}))};
                    }
                    removed++;
                }
            }
            if (!removed) throw new Error('There is no such finish in this room.');
            room.draw();
            return {removed};
        }
    });

    define('divide_room', {
        kind: 'edit',
        description: 'Divide a room into regions with a line from wall to wall: named zones on "rooms", or areas with different finishes on the other sheets.',
        input: {
            room: text('Room ID'), sheet: {enum: Object.keys(REGIONS).filter(name => name !== 'shtukaturka')},
            path: list(point('Point'), 'Both ends are moved to the nearest wall.', {minItems: 2})
        },
        required: ['room', 'sheet', 'path'],
        sheet: ({sheet}) => sheet === 'rooms' ? 'create_walls' : sheet,
        run({room: id, sheet, path}) {
            const room = record('rooms2', id);
            const toWall = p => {
                const near = room.edges.map(edge => LIB.projection(p, edge)).filter(Boolean).sort((a, b) => LIB.distance(p, a) - LIB.distance(p, b))[0];
                if (!near || LIB.distance(p, near) > 60) throw new Error(`(${p.x}, ${p.y}) is not within 60 cm of a wall of this room.`);
                return near;
            };
            const points = [toWall(path[0]), ...path.slice(1, -1), toWall(path.at(-1))];
            if (points.slice(1, -1).some(p => !LIB.isPointOverPolygon(p, room.polygon))) throw new Error('The line has to stay inside the room.');
            const before = room[REGIONS[sheet].list].length;
            const delimiter = new ZoneDelimiter({type: sheet === 'rooms' ? 'zone' : rename_plan(sheet) || sheet, plan, id_room: id, points});
            room.delimiters[delimiter.id] = delimiter;
            delimiter.draw({bind: 1});
            room.draw();
            room.drawZoneLegends();
            const regions = room[REGIONS[sheet].list];
            if (regions.length <= before) throw new Error('The line does not divide the room.');
            return {id: delimiter.id, regions: regions.map(region => ({at: position(get_point_in_polygon(region.polygon, {w: 10, h: 10})), points: region.polygon.map(position)}))};
        }
    });

    define('add_ceiling_niche', {
        kind: 'edit',
        sheet: 'ceiling',
        description: 'Leave a curtain niche in the suspended ceiling along a wall.',
        input: {room: text('Room ID'), wall: text('Wall ID')},
        required: ['room', 'wall'],
        run({room: id, wall: wallId}) {
            const room = record('rooms2', id), wall = record('walls', wallId);
            const along = edge => [edge.s || edge.p1, edge.e || edge.p2].every(p => {
                const near = LIB.projection(p, LIB.line(wall.p1, wall.p2, 20, 20));
                return near && LIB.distance(p, near) <= wall.depth / 2 + 1;
            });
            const edgesOf = ceiling => ceiling.edges || LIB.polygonEdges(ceiling.polygon);
            // Only the regions at this wall matter; others may have no ceiling or a painted one.
            const bordering = room.ceilings.map(ceiling => ({ceiling, index: edgesOf(ceiling).findIndex(along)})).filter(({index}) => index >= 0);
            if (!bordering.length) throw new Error('This wall does not border the ceiling of the room.');
            const finished = bordering.filter(({ceiling}) => ceiling.exist);
            if (!finished.length) throw new Error('Choose the ceiling at this wall with set_finish first.');
            const target = finished.find(({ceiling}) => !['paint_ceiling', 'whitewash_ceiling'].includes(ceiling.material));
            if (!target) throw new Error('A painted or whitewashed ceiling cannot have a niche.');
            const {ceiling, index} = target;
            const niche = {exist: true, id: LIB.id(), temp: false};
            (ceiling.niches ||= [])[index] = niche;
            room.draw();
            room.restoreAfterChangeNisha(ceiling);
            return {id: niche.id};
        }
    });

    define('demolish', {
        kind: 'edit',
        sheet: 'break_walls',
        description: 'Mark parts of the original plan for demolition: whole walls, a section of a wall, openings, old radiators and boards. They stay on "init" and disappear from later sheets.',
        input: {
            walls: list(text('Wall ID'), 'Whole walls'),
            section: object({wall: text('Wall ID'), from: number('Distance from p1', {minimum: 0}), to: number('Distance from p1', {minimum: 0})}, ['wall', 'from', 'to'], 'Section of one wall'),
            openings: list(text('Door or window ID'), 'Openings to take out'),
            items: list(text('Item ID'), 'Items of type radiator_old or electric_shield_old'),
            undo: {type: 'boolean', description: 'Keep these objects after all.'}
        },
        run({walls = [], section, openings = [], items = [], undo = false}, bridge) {
            if (!walls.length && !section && !openings.length && !items.length) throw new Error('Name at least one object.');
            const document = bridge.copy(), flag = undo ? 0 : 1;
            for (const id of walls) {
                const wall = record('walls', id);
                if (wall.plan !== 'a') throw new Error(`"${id}" is a new partition. Use delete_objects.`);
                if (wall.role === 'balcony') throw new Error('A balcony parapet cannot be demolished.');
                const target = document.walls[id];
                Object.assign(target, {demount: flag, sectors: {}});
                for (const hole of Object.values(target.holes || {})) delete hole.demount;
            }
            if (section) {
                const wall = record('walls', section.wall), length = LIB.distance(wall.p1, wall.p2);
                if (wall.plan !== 'a' || wall.demount) throw new Error('Choose an original wall that stays otherwise.');
                if (section.to - section.from < 1 || section.to > length) throw new Error(`The section has to lie within 0 and ${round(length)}.`);
                const sectors = document.walls[section.wall].sectors ||= {};
                const p1d = (section.from + section.to) / 2, width = section.to - section.from;
                for (const other of Object.values(sectors)) {
                    const overlaps = Math.abs(other.p1d - p1d) < (other.width + width) / 2;
                    if (overlaps && !undo) throw new Error('A part of this section is already marked.');
                    if (overlaps) delete sectors[other.id];
                }
                if (!undo) {
                    const id = LIB.id();
                    sectors[id] = {id, p1d, width};
                }
            }
            for (const id of openings) {
                const wall = Object.values(document.walls).find(wall => wall.holes?.[id]);
                if (!wall) throw new Error(`No opening "${id}".`);
                wall.holes[id].demount = flag;
            }
            for (const id of items) {
                if (!['radiator_old', 'electric_shield_old'].includes(record('items', id).props.name)) throw new Error(`"${id}" cannot be demolished. Use delete_objects.`);
                document.items[id].demount = flag;
            }
            bridge.restore(document);
        }
    });

    define('set_light_group', {
        kind: 'edit',
        sheet: 'light_connections',
        description: 'Change the colour of a light group or the switch key that controls it. If the key is taken, the two groups swap keys. Create groups with connect, type "cable".',
        input: {
            group: text('Group ID from get_overview'), color: {type: 'string', pattern: '^#[0-9a-fA-F]{6}$'},
            switch: text('Switch post ID from the "keys" of the group'), key: {type: 'integer', minimum: 1, maximum: 3}
        },
        required: ['group'],
        run({group: id, color, switch: switchId, key}) {
            const group = record('cables', id);
            if (color) group.setCustomColor(color);
            if (switchId || key) {
                const keys = cabling.switches_list[socketsGroup.getSocketById(switchId)?.name];
                if (!key || !(switchId in group.control_keys)) throw new Error('Pass both key and a switch from the "keys" of this group.');
                if (key > keys) throw new Error(`This switch has only ${keys} keys.`);
                lightingControls.assignKey(group, switchId, key);
            }
        }
    });

    define('set_ceiling_height', {
        kind: 'edit',
        description: 'Set the ceiling height of the whole plan, from the slab to the ceiling. Devices with over_floor.from_ceiling, such as wall junction boxes, move with the ceiling, others keep their height from the floor. "above_ceiling" lists devices that are higher than the ceiling now.',
        input: {height: number('Centimetres', {minimum: 50, maximum: 999})},
        required: ['height'],
        run({height}) {
            project.setHeigth(height);
            mountingHeights.follow();
            const above = mountingHeights.aboveCeiling().map(({props}) => ({id: props.id, name: props.name, title: toolTitle(props.name), over_floor: mountingHeights.heightOf({props})}));
            return above.length ? {above_ceiling: above} : {};
        }
    });

    define('set_cable_reserve', {
        kind: 'edit',
        description: 'Set the reserve of cable for waste and coil ends, in per cent of the calculated length. There is no standard value: ask the user.',
        input: {percent: number('Per cent', {minimum: 0, maximum: 100})},
        required: ['percent'],
        run({percent}) {
            wiringLayers.reserve = percent;
        }
    });

    // ---- electrical boards ----

    // Boards are not in "collections": they have no place on the plan, and only their own rules may change them.
    const nullable = schema => ({...schema, type: [schema.type, 'null'], ...(schema.enum && {enum: [...schema.enum, null]})});
    const DEVICE_FIELDS = Object.fromEntries(Object.entries(boardModel.FIELDS).map(([name, {values, flag, max}]) => [name, nullable({
        ...(flag ? {type: 'boolean'} : values ? {type: 'string', enum: Object.keys(values)} : {type: 'number', exclusiveMinimum: 0, maximum: max}),
        description: {
            poles: '1N and 3N have a switched neutral.', current: 'Rated current, A', curve: 'Tripping characteristic', leakage: 'Rated residual current, mA',
            rcd_type: 'Type of residual current', selective: 'Time-delayed, type S', transfer: 'Change-over by hand (three positions, I-0-II) or automatic', spd_type: 'Type (class) of the surge protection device',
            phase: 'Phase of a single-phase device in a three-phase board',
            width: 'DIN modules. Breakers, RCDs, switches and SPDs take one per pole unless set. Others depend on the maker.'
        }[name]
    })]));

    function boardReport(board, survey) {
        const metres = cables => round(cables.reduce((sum, {length}) => sum + length, 0));
        const codes = boardModel.codes(board);
        return {
            id: board.id, name: board.name, item: board.item, ...(board.item && !ITEMS[board.item] && {item_note: 'This symbol is not on the plan any more.'}),
            fed_by: board.fed_by, places: board.places ?? null, per_row: board.per_row ?? null, pitch: board.pitch ?? null, label_height: board.label_height ?? null, modules: boardModel.modules(board),
            devices: boardModel.tree(board).map(({device, depth}) => ({...device, depth, code: codes.get(device.id), title: [boardModel.title(device), boardModel.ratings(device)].filter(Boolean).join(' ')})),
            lines: board.lines.map(line => {
                const {cables, length} = survey.lines.get(line.id);
                const backup = line.device ? boardModel.sourcesOf(board, line.device).map(({id}) => id) : [];
                return {id: line.id, number: line.number, name: line.name, device: line.device, laying: line.laying ?? null, ...(backup.length && {backup}),
                    cables: cables.map(({id, type, length, inherited}) => ({id, type, length_with_lifting_m: round(length), ...(inherited && {through_box: true})})),
                    length_with_lifting_m: metres(cables), length_with_reserve_m: round(wiringLayers.withReserve(length))};
            })
        };
    }

    define('get_boards', {
        kind: 'read',
        description: 'Electrical boards with their contents: devices from the inlet down ("from" = the device that feeds it, "depth" = level), lines with cables and metres, "backup" = generators and inverters that can feed the line without the grid, used DIN modules ("missing" = do not fit at all, "unplaced" = do not fit on the rails in this order). Also power cables without a line, and board symbols on the plan that have no board yet. Cables behind junction boxes take the line of the cable that comes in ("through_box").',
        run(args, bridge) {
            manager_lining.project_update_length();
            const survey = boardModel.survey();
            const list = boardModel.all();
            return {
                revision: bridge.revisionOf(bridge.copy()), boards: list.map(board => boardReport(board, survey)),
                cables_without_line: survey.free.map(({id, type, length}) => ({id, type, length_with_lifting_m: round(length)})),
                cables_between_lines: [...survey.conflicts].map(([id, lines]) => ({id, lines})),
                symbols_without_board: Object.values(ITEMS).filter(({props}) => boardModel.SYMBOLS.includes(props.name) && !list.some(({item}) => item === props.id)).map(({props}) => props.id)
            };
        }
    });

    define('check_boards', {
        kind: 'read',
        description: 'Compares the boards with the Ukrainian codes ДБН В.2.5-23:2025 and ПУЕ:2026: breaker against cable section, RCD and arc fault protection of sockets, bathrooms and stoves, selectivity, surge protection. "level": must = the code demands it, advice = it recommends it, unknown = something is not filled in, so it was not checked. "clause" is the place in ДБН unless ПУЕ is named. Load, short-circuit currents and voltage drop are not calculated. It changes nothing: tell the user, and let the user decide.',
        run(args, bridge) {
            return {revision: bridge.revisionOf(bridge.copy()), findings: boardChecks.check()};
        }
    });

    define('get_board_diagram', {
        kind: 'read',
        description: 'Draws a board as the user prints it: the one-line diagram with a table of lines, then the DIN rail. Returns one A4 sheet as a PNG and the titles of all sheets. With set "parts" it draws the list of what to buy, see get_board_parts. "labels" is what is glued to the board: stickers for the devices at their real size the list of lines for the door and tags for the cables. "protocol" is a form for measurements with empty cells. The user saves each set as a PDF from the window of the board.',
        input: {
            board: text('ID of the board.'), sheet: {type: 'integer', minimum: 1, description: 'Number of the sheet. Default 1.'},
            set: {type: 'string', enum: ['diagram', 'parts', 'labels', 'protocol'], description: 'Default diagram.'},
            pixels: {type: 'integer', minimum: 800, maximum: 2400, description: 'Width of the image. Default 1600.'}
        },
        required: ['board'],
        run({board, sheet, pixels, set}) {
            manager_lining.project_update_length();
            return boardsUi.picture(boardModel.get(board), sheet, pixels, set);
        }
    });

    define('get_board_parts', {
        kind: 'read',
        description: 'What to buy for a board: devices with the article of Hager when the catalogue has exactly such a device, fork comb busbars with the lengths of the pieces in modules, N bars for the inlet and for each RCD and the PE bar with the number of conductors and holes, blanks for the free places, WAGO connectors for the junction boxes on its lines. "hager_terminal" is a terminal of Hager that can replace the bars. "warnings" are in Ukrainian, as printed.',
        input: {board: text('ID of the board.')},
        required: ['board'],
        run({board}, bridge) {
            manager_lining.project_update_length();
            const {devices, combs, bars, connectors, ...rest} = boardParts.parts(boardModel.get(board));
            return {
                revision: bridge.revisionOf(bridge.copy()), ...rest,
                devices: devices.map(({title, codes, article, breaking}) => ({title, codes, count: codes.length, hager: article || null, ...(breaking && {breaking_capacity_ka: breaking})})),
                combs: combs.map(({poles, places, article, count, pieces, feeds}) => ({poles, modules: places, hager: article, count, pieces: pieces.map((modules, i) => ({modules, fed_by: feeds[i]}))})),
                bars: bars.map(({kind, of, needed, holes, article}) => ({kind, ...(kind === 'N' && {behind_rcd: of}), conductors: needed, holes, hager_terminal: article})),
                connectors: connectors.map(({article, ways, upTo, count, lines}) => ({wago: article, conductors: ways, up_to_mm2: upTo, count, lines: Object.fromEntries(lines)}))
            };
        }
    });

    define('set_board', {
        kind: 'edit',
        description: 'Create an electrical board, or change one when "id" is given. A board may exist without a symbol on the plan, e.g. a meter board on the staircase.',
        input: {
            id: text('Board to change. Omit to create one.'), name: text('Name such as "ЩО-1". A new board gets the next free one.'),
            item: nullable(text('ID of its symbol on the plan: electric_shield, electric_shield_internal or electric_shield_old.')),
            fed_by: nullable(text('ID of the line of another board that feeds this one. null = its own supply.')),
            places: nullable({type: 'integer', minimum: 1, maximum: 1000, description: 'DIN modules that fit into the enclosure'}),
            per_row: nullable({type: 'integer', minimum: 1, maximum: 48, description: 'How many of them fit on one rail. Without it the diagram takes 12.'}),
            pitch: nullable({type: 'number', minimum: 17, maximum: 18.5, description: 'Width of one module in mm, for stickers. Without it 17.5.'}),
            label_height: nullable({type: 'number', minimum: 8, maximum: 45, description: 'Height of the stickers in mm. Without it 20.'})
        },
        run({id, ...values}) {
            if (values.item && !boardModel.SYMBOLS.includes(record('items', values.item).props.name)) throw new Error(`"${values.item}" is not a board symbol. Use list_objects with name "electric_shield" or "electric_shield_internal".`);
            return {board: boardModel.setBoard({id, ...values}).id};
        }
    });

    define('set_board_devices', {
        kind: 'edit',
        description: 'Add devices to a board, or change those whose "id" is given. Chain them with "from". An RCD may feed several breakers; a surge protection device (spd) is a branch and feeds nothing. New devices go last; "order" rearranges them. Ratings are never guessed: ask the user or leave them out.',
        input: {
            board: text('Board ID'),
            devices: list(object({
                id: text('Device to change. Omit to add one.'),
                key: text('Any name for a new device, so that later entries of this call can use it in "from".'),
                kind: {enum: Object.keys(boardModel.KINDS), description: 'breaker = MCB, rcd = RCD without overcurrent protection, rcbo = RCD with a breaker, afdd = arc fault detection (a combined one also has "curve" for its breaker and "leakage" for its RCD), spd = surge protection, switch = load switch, changeover = change-over switch between two supplies ("from" = position I, "reserve" = position II), generator and inverter = sources beside the board that take no modules; an inverter may have "from", its mains input, a generator may not, other = describe it in "name".'},
                from: nullable(text('ID or key of the device that feeds it. null = the inlet of the board.')),
                reserve: nullable(text('Only for a changeover: ID or key of the device at its second input, e.g. a generator, or the breaker behind it.')),
                name: nullable({type: 'string', description: 'Designation, e.g. "QF1"'}), note: nullable({type: 'string', description: 'Maker, model, anything else'}),
                ...DEVICE_FIELDS
            }), 'Devices to add or change'),
            order: list(text('ID or key of a device'), 'Devices of this board from left to right. Only the named ones change places, with each other. Those fed from the same device stand in this order.')
        },
        required: ['board'],
        run({board, devices = [], order}) {
            if (!devices.length && !order) throw new Error('Give "devices", "order" or both.');
            const named = devices.map(({key}) => key).filter(Boolean), twice = named.find((key, i) => named.indexOf(key) !== i);
            if (twice) throw new Error(`Two devices of this call have the key "${twice}", so "from" would be ambiguous. Give each its own.`);
            const keys = new Map();
            const ids = devices.map(({key, ...values}) => {
                if (!values.id && !values.kind) throw new Error('A new device needs "kind".');
                for (const field of ['from', 'reserve']) if (keys.has(values[field])) values[field] = keys.get(values[field]);
                const {id} = boardModel.setDevice(board, values);
                if (key) keys.set(key, id);
                return id;
            });
            if (order) boardModel.orderDevices(board, order.map(id => keys.get(id) ?? id));
            return {devices: ids};
        }
    });

    define('set_board_lines', {
        kind: 'edit',
        description: 'Add lines (circuits) to a board, or change those whose "id" is given: number, name, the device that protects the line, and its cables from cables_socket. A cable belongs to one line; giving it to another moves it. A number taken by another line of the board is exchanged with it.',
        input: {
            board: text('Board ID'),
            lines: list(object({
                id: text('Line to change. Omit to add one.'), number: {type: 'integer', minimum: 1, maximum: 9999, description: 'Defaults to the next number of this board.'},
                name: {type: 'string', description: 'What the line feeds'}, device: nullable(text('Device ID')),
                laying: nullable({type: 'string', enum: Object.keys(boardModel.LAYING), description: 'How the cables are laid, by IEC 60364-5-52: B2 = in conduit, or without it in a building void lower than 5 cable diameters, B1 = without conduit in a void of 5 to 20 cable diameters, such as above a suspended ceiling, C = in plaster or on the wall, A2 = in conduit in a thermally insulated wall. It decides the highest breaker rating.'}),
                cables: {type: 'array', items: text('Cable ID'), maxItems: 200, description: 'All cables of the line; replaces the previous list. Cables behind a junction box need not be listed.'}
            }), 'Lines')
        },
        required: ['board', 'lines'],
        run({board, lines}) {
            for (const id of lines.flatMap(({cables}) => cables || [])) record('cables_socket', id);
            return {lines: lines.map(line => boardModel.setLine(board, line).id)};
        }
    });

    define('delete_from_boards', {
        kind: 'edit',
        destructive: true,
        description: 'Delete boards, devices or lines by ID. Cables and symbols stay on the plan. What a deleted device fed moves to its source, its lines stay without a device.',
        input: {ids: list(text('ID of a board, device or line'), 'IDs to delete')},
        required: ['ids'],
        run({ids}) {
            for (const id of ids) boardModel.remove(id);
        }
    });

    // ---- whole project, used by the file tools of the MCP server ----

    define('read_document', {
        kind: 'read', internal: true, description: 'Complete native document.',
        run(args, bridge) {
            const plan = bridge.copy();
            return {revision: bridge.revisionOf(plan), document: {plan, visual: ''}};
        }
    });

    define('replace_document', {
        kind: 'edit', internal: true, description: 'Replace the whole project.',
        input: {document: {type: 'object'}},
        required: ['document'],
        sheet: 'init',
        // The server keeps the replaced project in its history directory.
        committed: () => project.save(false, true, '', {parent_id: 1, visual_data: ''}),
        run({document: file}, bridge) {
            const plan = upgradePlannerPlan(file.plan ?? file);
            plan.total_height = Number(plan.total_height) || 270; // as in a new plan, not the height of the plan before
            bridge.restore(plan);
            const lost = collections.filter(name => name !== 'rooms2').flatMap(name => Object.keys(plan[name] || {})
                .filter(id => !storages()[name][plan[name][id].id ?? id]).map(id => name + '/' + id));
            return lost.length ? {rejected_by_editor: lost} : {};
        }
    });

    return {collections, get: name => commands.get(name), all: () => [...commands.values()]};
})();
if (typeof module !== 'undefined') module.exports = agentCommands;
