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
    const wayfinder = typeof cableRoutes === 'undefined' ? require('./cable-routes.js') : cableRoutes;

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
        // The core makes the pieces anew with every drawing, so an edit of one would be lost.
        if (name === 'walls' && found?.child) throw new Error(`"${id}" is only what stays of wall "${found.child}", which is demolished in part. Use "${found.child}": its pieces follow from its demolished sections and openings.`);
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

    // A line is a graph: "matrix" tells which of its points are joined. Pairs of indexes.
    const segmentsOf = ({matrix}) => matrix.flatMap((row, from) => row.flatMap((link, to) => link && from < to ? [[from, to]] : []));

    function describe(name, value) {
        const base = {id: value.id};
        if (name === 'walls') return {...base, sheet: rename_plan(value.plan), p1: position(value.p1), p2: position(value.p2),
            depth: value.depth, height: value.height, material: value.material === 'none' ? undefined : value.material,
            balcony: value.role === 'balcony' || undefined, piece_of: value.child || undefined, demolished: value.demount ? true : undefined, openings: Object.values(value.holes || {}).map(hole => ({id: hole.id, type: hole.type, width: hole.width, distance: round(hole.p1d), demolished: hole.demount ? true : undefined}))};
        if (name === 'rooms2') return {...base, name: roomName(value), area_m2: value.area, points: value.points.map(position), finishes: finishesOf(value)};
        if (name === 'items') return {...base, name: value.name, title: toolTitle(value.name), point: position(value.pc), angle: round(value.angle || 0),
            room: value.id_room || undefined, sheets: [...new Set(Object.keys(value.plan || {}).map(sheetName))],
            posts: value.socket_group?.map(post => ({id: value.id + '|s|' + post.id, name: post.name, title: toolTitle(post.name)}))};
        if (LINES.includes(name)) return {...base, type: value.type, length_m: value.length, group: value.control_number,
            points: value.vertexes.map(vertex => ({id: vertex.id, type: vertex.type, point: position(vertex.point)})),
            segments: segmentsOf(value).map(([from, to]) => [value.vertexes[from].id, value.vertexes[to].id])};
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
    // What a record can do without. Without other fields the core draws it wrongly, puts its own value back or drops the record.
    const OPTIONAL = ['color_custom', 'over_floor.from_ceiling', 'plan.*'];
    function merge(target, patch, path) {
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
            const inner = path + '.' + key;
            if (key === '__proto__') throw new Error('Invalid field name');
            if (value !== null) result[key] = merge(result[key], value, inner);
            else if (key in result && !OPTIONAL.includes(inner) && !OPTIONAL.includes(path + '.*')) throw cannotRemove(inner, result[key]);
            else delete result[key];
        }
        if (isPoint(target) && !(isPoint(result) && Object.keys(patch).every(key => key in target))) throw new Error(`"${path}" is a point: {"x": number, "y": number} in centimetres.`);
        return result;
    }
    const cannotRemove = (path, value) => new Error(`"${path}" cannot be removed. Pass a new value. Now it is ${JSON.stringify(value).slice(0, 200)}.`);

    // The core rounds places when it saves them, moves walls by 1e-11 cm when it draws them, and leaves out zeros.
    function same(a, b) {
        if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 0.01;
        if (a && b && typeof a === 'object' && typeof b === 'object') {
            return Array.isArray(a) === Array.isArray(b) && [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => same(a[key], b[key]));
        }
        return a === b || (a || null) === (b || null) && ![a, b].includes(false) && ![a, b].includes('');
    }

    // The path of the first new value that the core has dropped from a record or replaced with its own. It puts a point on the face of a wall
    // and the like, so a point only has to be nearer to the new place than to the old one. Lists follow from the drawing, except the bends of a line.
    function dropped(patch, before, now, path = '') {
        for (const [key, value] of Object.entries(patch)) {
            const was = before?.[key], got = now?.[key];
            if (value === undefined || same(value, was) || agentBridge.isDerived(key, value)) continue;
            if (isPoint(value)) {
                if (!isPoint(got) || isPoint(was) && LIB.distance(got, value) >= LIB.distance(got, was)) return path + key;
            } else if (Array.isArray(value) && (!Array.isArray(got) || got.length !== value.length)) return path + key;
            else if (Array.isArray(value) && key !== 'vertexes') continue;
            else if (value && typeof value === 'object') {
                const inner = dropped(value, was, got, path + key + '.');
                if (inner) return inner;
            } else if (String(got) !== String(value) && !same(got, value)) return path + key;
        }
    }

    function checkKept(name, id, patch, before, now) {
        const path = dropped(patch, before, now);
        if (!path) return;
        const got = path.split('.').reduce((value, key) => value?.[key], now);
        throw new Error(`The editor did not keep "${path}" of "${id}": ${got === undefined ? `such records of ${name} do not store it` : 'it would be ' + JSON.stringify(got).slice(0, 200)}.`);
    }

    // What update_objects may change. The rest of a record belongs to other records, follows from these fields or has a command
    // of its own. The core takes any of it without a word, and then puts it back or loses what depends on it.
    const FIXTURES = ['fixture_class', 'fixture_color', 'fixture_shutters'];
    const CHANGEABLE = {
        items: ['pc', 'angle', 'width', 'height', 'self_height', 'over_floor', 'plan', 'socket_group', 'dimensions', ...FIXTURES, 'electric_direction',
            'scale_x', 'angle_view', 'radius_view', 'field_view', 'field_view_obstacle', 'waterspots_change_sequence'],
        walls: ['p1', 'p2', 'depth', 'height', 'material', 'holes'],
        pillars: ['pc', 'width', 'height', 'total_height', 'angle'], rigels: ['p1', 'p2', 'width', 'height', 'depth'],
        cables: ['color_custom'], cables_socket: ['type', 'vertexes'],
        ...Object.fromEntries(['cables_conditioner', 'cables_warm_floor', 'pipes', 'pipes_conditioner', 'pipes_heat', 'pipes_ventilation', 'pipes_warm_floor', 'freelines'].map(name => [name, ['vertexes']])),
        comments: ['p', 'pc', 'text', 'color'], rulers: ['p1', 'p2'], free_figures: ['pc', 'width', 'height', 'angle', 'color', 'width_stroke']
    };
    const OPENING_FIELDS = ['p1d', 'width', 'height', 'floor_height', 'depth', 'opening', 'position', 'offset', 'slopes', 'casing', 'casements', 'window_width', 'window_height', 'door_width', 'door_height', 'door_position',
        'window_sideworks', 'windowsill'];
    const lineFields = () => manager_lining.get_all_lining().map(lining => lining.name_object_lines);

    // Why a field is closed and what to do instead.
    function closed(collection, before, key, value) {
        const what = `"${key}" of "${before.id}" cannot be changed here. `;
        if (collection === 'items' && key === 'name') return `"${before.name}" cannot become "${value}". Delete the object and add another one.`;
        if (collection === 'items' && lineFields().includes(key)) return `"${key}" lists the lines that are joined to "${before.id}". Use connect or delete_objects.`;
        if (collection === 'rooms2') return what + 'Rooms follow from walls. Use set_room for names, set_finish and remove_finish for finishes, divide_room for zones.';
        if (['demount', 'sectors'].includes(key)) return what + 'Use demolish for walls, openings, old radiators and old boards, and delete_objects for the rest.';
        if (LINES.includes(collection)) return what + `Use ${collection === 'cables' ? 'set_light_group, ' : ''}connect or delete_objects.`;
        return what + `The editor works it out itself or keeps it for another object. These fields can be changed: ${(CHANGEABLE[collection] || []).join(', ') || 'none'}.`;
    }

    function refuseUnknown(what, given, known, all = known) {
        const wrong = Object.keys(given).find(field => !all.includes(field));
        if (wrong === undefined) return;
        const meant = agentSearch.closest(wrong, all);
        throw new Error(`${what} no field "${wrong}".${meant ? ` Did you mean "${meant}"?` : ''} Fields that can be changed: ${known.join(', ') || 'none'}.`);
    }

    // The part of a patch that really changes the record, merged with what is there: a whole record written back changes nothing.
    // Fields that the core works out are left as they are, and "ignored" names them.
    function changesOf(collection, before, given, ignored) {
        const open = CHANGEABLE[collection] || [], changed = {};
        refuseUnknown(`Records of ${collection} have`, given, open, [...open, 'demount', ...Object.keys(before)]);
        if (collection === 'items') checkModel(before.name, Object.keys(given).filter(key => given[key] !== null && !same(given[key], before[key])));
        for (const [key, patch] of Object.entries(given)) {
            if (open.includes(key)) {
                const now = patch === null ? undefined : merge(before[key], patch, key);
                if (patch === null && key in before && !OPTIONAL.includes(key)) throw cannotRemove(key, before[key]);
                if (!same(now, before[key])) changed[key] = now;
            } else {
                const isKept = patch !== null && formOf(patch) === formOf(before[key]) && same(formOf(patch) === 'an object' ? {...before[key], ...patch} : patch, before[key]);
                if (isKept) continue;
                // The rooms of the original plan get new IDs with every drawing.
                if (!agentBridge.isDerived(key, before[key]) && !(key === 'id_room' && before.plan?.a)) throw new Error(closed(collection, before, key, patch));
                ignored.push(key);
            }
        }
        return changed;
    }

    // Fields that only some models have. The core keeps them in any record.
    const CAMERA_SWITCHES = ['field_view', 'field_view_obstacle'];
    const MODELS = [
        [['angle_view', 'radius_view', ...CAMERA_SWITCHES], name => name in cameras_sensors, 'cameras and sensors'],
        [['waterspots_change_sequence'], name => piping.water_drainage_items.includes(name), 'water outlets']
    ];
    function checkModel(name, keys) {
        for (const [fields, isTheirs, theirs] of MODELS) {
            const wrong = keys.find(key => fields.includes(key));
            if (wrong && !isTheirs(name)) throw new Error(`"${name}" (${toolTitle(name)}) has no "${wrong}": it is for ${theirs}.`);
        }
    }

    // ---- values ----

    // Older plans keep some heights as text.
    const isHeight = value => typeof value === 'string' ? /^\d+(\.\d+)?$/.test(value) : Number.isFinite(value) && value >= 0;
    const FAR = 9e4; // the core deletes objects that are further from the corner of the drawing, and those exactly in it. Ends of walls and lines may be there.

    function checkPlace(p, path) {
        if (!isPoint(p)) throw new Error(`"${path}" is a point: {"x": number, "y": number} in centimetres.`);
        const isCorner = Math.abs(p.x) < 0.01 && Math.abs(p.y) < 0.01 && !/^(p1|p2|vertexes\.point)$/.test(path);
        if (isCorner || Math.abs(p.x) > FAR || Math.abs(p.y) > FAR) throw new Error(`(${p.x}, ${p.y}) is not on the drawing: the editor deletes objects there.`);
    }

    // [smallest, largest]
    const RANGES = {
        width: [0.1, 1e4], height: [0.1, 1e4], depth: [0.1, 1e3], total_height: [1, 1e3], self_height: [0, 1e3], angle: [-360, 360], angle_view: [1, 360], radius_view: [0.1, 10], width_stroke: [0.1, 100],
        p1d: [0, 1e5], floor_height: [0, 1e3], slopes: [0, 1e3], offset: [-1e3, 1e3], window_width: [10, 1e4], window_height: [10, 1e3], door_width: [10, 1e4], door_height: [10, 1e3], casements: [1, 5]
    };
    // The sizes that the menus of the editor allow for the building itself.
    const bodyOf = (collection, {role}) => {
        const {wall, rigel, pillar, gypsum_box: box} = defs, of = role === 'gypsum' ? box : pillar;
        return {
            walls: {depth: [wall.depthMin, wall.depthMax]}, rigels: {depth: [rigel.depthMin, rigel.depthMax], height: [rigel.heightMin, rigel.heightMax]},
            pillars: {width: [of.widthMin, of.widthMax], height: [of.heightMin, of.heightMax]}
        }[collection] || {};
    };
    const FLAGS = ['casing', 'field_view', 'field_view_obstacle', 'waterspots_change_sequence'];

    function checkValue(path, value) {
        const key = path.split('.').at(-1), range = RANGES[key];
        if (range && !(typeof value === 'number' && value >= range[0] && value <= range[1])) throw new Error(`"${path}" is a number from ${range[0]} to ${range[1]}, not ${JSON.stringify(value)}.`);
        if (FLAGS.includes(key) && ![0, 1].includes(value)) throw new Error(`"${path}" is 0 or 1, not ${JSON.stringify(value)}.`);
        if (key === 'scale_x' && ![1, -1].includes(value)) throw new Error(`"scale_x" is 1, or -1 for a mirrored object, not ${JSON.stringify(value)}.`);
        if (['color', 'color_custom'].includes(key) && !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`"${path}" is a colour like "#aa3300", not ${JSON.stringify(value)}.`);
        if (['pc', 'p', 'p1', 'p2'].includes(key)) checkPlace(value, path);
        if (key === 'text' && !(typeof value === 'string' && value.trim())) throw new Error('"text" is the text of the comment.');
    }

    // Settings with a list of values. The core keeps any other value, and then works with its default.
    function chooseOption(field, given, name, owner) {
        const isFixture = FIXTURES.includes(field), isOwn = !isFixture || (field === 'fixture_shutters' ? fixture_options.isSocketItem(owner) : fixture_options.isAllowedItem(owner));
        const options = {fixture_class: fixture_options.getClassOptions(), fixture_color: fixture_options.colorOptions, fixture_shutters: fixture_options.shutters}[field] || Object.values(global_tools[name]?.custom_options?.[field]?.options || {});
        if (!isOwn || !options.length) throw new Error(`"${name}" (${toolTitle(name)}) has no "${field}".`);
        const choice = options.map(({value, title}) => `"${value}" (${title})`).join(', ');
        const wrong = formOf(given) === 'an object' && Object.keys(given).find(key => !['value', 'title'].includes(key));
        const option = options.find(({value}) => value === given?.value);
        if (formOf(given) !== 'an object' || wrong || !option) throw new Error(`"${field}" is an object: {"value": …} with one of ${choice}.`);
        return {value: option.value, title: option.title};
    }

    // The new "over_floor" of a device. "now" is its own one, or the one of the catalogue.
    function mountAt(given, now, item) {
        const example = 'Pass {"over_floor": {"value": 90}}: centimetres from the finished floor to the middle of a socket or to the lower edge of a board.';
        if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Error(`"over_floor" is an object. ${example}`);
        const wrong = Object.keys(given).find(key => !['value', 'display', 'from_ceiling', 'vd'].includes(key)); // vd = the default of the core
        if (wrong) throw new Error(`"over_floor" has no field "${wrong}". ${example}`);
        if (!now) throw new Error(`"${item.name}" (${toolTitle(item.name)}) has no mounting height.`);
        if ('value' in given && !isHeight(given.value)) throw new Error(`${JSON.stringify(given.value)} is not a height. ${example}`);
        if ('display' in given && typeof given.display !== 'boolean') throw new Error('"over_floor.display" is true or false: whether the plan shows the height.');
        const hang = given.from_ceiling, place = {...now, ...given, vd: now.vd}, isMoved = 'value' in given && Number(given.value) !== Number(now.value);
        if (hang && !(typeof hang.distance === 'number' && hang.distance >= 0 && Object.keys(hang).every(key => ['distance', 'height'].includes(key))) || hang !== undefined && hang !== null && typeof hang !== 'object') {
            throw new Error('"from_ceiling" is {"distance": 30}: the device hangs 30 cm below the ceiling and follows it. null lets it go.');
        }
        if (!hang) {
            if (isMoved || hang === null) delete place.from_ceiling;
            return place;
        }
        if (now.from_ceiling && same(hang.distance, now.from_ceiling.distance) && !isMoved) return {...place, from_ceiling: now.from_ceiling};
        // "height" is what the editor has worked out from the distance. A value of its own means another wish.
        if (isMoved && Number(given.value) !== hang.height) throw twoHeights();
        if (global_tools[item.name]?.anchor !== 'wall' || item.slope_side) throw new Error(`"${item.name}" (${toolTitle(item.name)}) does not hang on a wall, so its height is not counted from the ceiling. Pass "value".`);
        return {...place, from_ceiling: {distance: hang.distance}};
    }

    const twoHeights = () => new Error('"value" counts from the floor and "from_ceiling" from the ceiling. Pass one of them. To let the device go from the ceiling, pass "from_ceiling": null with the value.');

    // Records keep some sheets under names of their own.
    const SHEET_KEYS = {init: 'a', break_walls: 'b', create_walls: 'c', waterplan: 'water', shtukaturka: 'plaster', styazhka: 'floor_cap'};
    const sheetKey = sheet => SHEET_KEYS[sheet] || sheet, sheetName = key => Object.values(SHEET_KEYS).includes(key) ? rename_plan(key) : key;
    const keysOf = plan => Object.fromEntries(Object.entries(plan || {}).map(([sheet, value]) => [sheetKey(sheet), value]));

    function sheetsFor(given, {name, plan: before = {}}) {
        const own = keysOf(global_tools[name]?.plan), sheets = {...before};
        if (formOf(given) !== 'an object') throw new Error('"plan" lists the sheets that show the object: {"light": 1}. null takes it off one.');
        for (const [sheet, value] of Object.entries(keysOf(given))) {
            if (value === null || same(value, before[sheet])) {
                // The catalogue lists the sheet of water under both of its names.
                if (value === null) for (const key of Object.keys(sheets)) if (sheetKey(key) === sheet) delete sheets[key];
                continue;
            }
            if (name === 'socket_group') throw new Error('The sheets of a frame follow from its devices.');
            if (!(sheet in own || sheet in before)) throw new Error(`"${sheet}" is not a sheet of "${name}" (${toolTitle(name)}). Its sheets: ${[...new Set(Object.keys({...own, ...before}).map(sheetName))].join(', ')}.`);
            if (!(Number.isInteger(value) && value > 0)) throw new Error(`"plan.${sheet}" is a positive number, or null to take the object off this sheet, not ${JSON.stringify(value)}.`);
            sheets[sheet] = own[sheet] ?? value;
        }
        if (!Object.keys(sheets).length) throw new Error('The object has to stay on one sheet at least, or nobody would see it. Use delete_objects to remove it.');
        if (name === 'socket_group' && !same(sheets, before)) throw new Error('The sheets of a frame follow from its devices.');
        return sheets;
    }

    function showDimensions(given, {dimensions: now}) {
        if (formOf(given) !== 'an object' || Object.keys(given).some(key => key !== 'display') || !LOOSE['dimensions.display'](given.display)) {
            throw new Error('"dimensions" is {"display": true} or {"display": false}: whether the plan shows the distances to the walls.');
        }
        return now && Number(now.display) === Number(given.display) ? now : {display: Number(given.display)}; // the core keeps it so
    }

    // Fields of an item with rules of their own. "before" is its record.
    const SETTINGS = {
        socket_group: changePosts, over_floor: (given, before) => mountAt(given, before.over_floor, before), plan: sheetsFor, dimensions: showDimensions,
        ...Object.fromEntries([...FIXTURES, 'electric_direction'].map(field => [field, (given, before) => chooseOption(field, given, before.name, before)]))
    };

    // Openings of a wall. The reply lists the fields that differ, for each opening.
    function changeOpenings(wall, before, given) {
        const edited = {};
        for (const [id, patch] of Object.entries(given)) {
            const own = before.holes?.[id];
            if (!own) throw new Error(`Wall "${before.id}" has no opening "${id}". Use add_opening for a new one.`);
            if (patch === null) throw new Error(`Use delete_objects with the collection "openings" to remove "${id}".`);
            if (formOf(patch) !== 'an object') throw new Error(`"holes.${id}" is an object with the fields to change: {"width": 90}, not ${JSON.stringify(patch)}.`);
            refuseUnknown('An opening has', patch, OPENING_FIELDS, [...OPENING_FIELDS, 'demount', ...Object.keys(own)]);
            const hole = wall.holes[id] = {...own}, path = key => `holes.${id}.${key}`;
            for (const [key, value] of Object.entries(patch)) {
                if (!OPENING_FIELDS.includes(key)) {
                    if (value !== null && same(formOf(value) === 'an object' ? {...own[key], ...value} : value, own[key])) continue;
                    throw new Error(`"${path(key)}" cannot be changed here. Move an opening by "p1d", the distance from p1 of the wall to its centre. For another type delete it and use add_opening, and to take it out of an old wall use demolish. Fields that can be changed: ${OPENING_FIELDS.join(', ')}.`);
                }
                if (value === null && key in own) throw cannotRemove(path(key), own[key]);
                const now = value === null ? undefined : merge(own[key], value, path(key));
                if (same(now, own[key])) continue;
                if (['window_sideworks', 'windowsill'].includes(key)) hole[key] = chooseOption(key, value, own.type === 'windoor' ? 'window_balcony' : own.type, own);
                else {
                    checkValue(path(key), now);
                    const letters = {opening: (directionOf(own.type) || own.opening)?.includes('-') ? /^[lr]-[lr]$/ : /^[lr]$/, position: /^[lrc]$/, door_position: /^[lr]$/}[key];
                    if (letters && !(own[key] && own[key] !== 'n' && letters.test(now))) throw new Error(`"${path(key)}" cannot be ${JSON.stringify(now)}. Now it is ${JSON.stringify(own[key])}.`);
                    if (own[key] === undefined || key === 'casing' && own.group !== 'doors' || key === 'casements' && own.group !== 'windows') throw new Error(`An opening of type "${own.type}" has no "${key}".`);
                    hole[key] = now;
                }
                (edited[id] ||= []).push(key);
            }
        }
        // Several openings may change places, so they are compared when all of them are where they go.
        for (const id of Object.keys(edited)) edited[id] = completeOpening(wall.holes[id], edited[id]);
        for (const id of Object.keys(edited)) {
            fitOpening(wall, wall.holes[id], edited[id]);
        }
        return edited;
    }

    // A new door in the place of an old one: the editor does not draw the old one after the renovation while the two know about each other.
    // It takes them for a pair while their ends are within 0.5 cm along each axis.
    const isTogether = (a, b) => ['p1', 'p2'].every(end => LIB.arePointsEqual(a[end], b[end]));
    const twinOf = ({holes}, hole) => Object.values(holes || {}).find(other => (hole.replacement && other.hasReplacement || hole.hasReplacement && other.replacement)
        && other !== hole && isTogether(other, hole));
    // Doors come apart when one of them is moved, and also when their wall turns.
    function checkPairs(before, {holes}) {
        for (const hole of Object.values(before.holes || {})) {
            const twin = hole.replacement && twinOf(before, hole);
            if (twin && !isTogether(holes[hole.id], holes[twin.id])) {
                throw new Error(`"${twin.id}" and "${hole.id}" are the old and the new door of one opening, so they keep the same place and width. To make another opening, delete the new door and use add_opening.`);
            }
        }
    }

    // The sizes that the menus of the core allow.
    const limitsOf = ({type, group}) => type === 'ventHole' ? {width: [defs.vent_hole.widthMin, defs.vent_hole.widthMax]} : type === 'windoor' ? {
        door_width: [defs.windoor.door.width_min, defs.windoor.door.width_max], window_width: [defs.windoor.window.width_min, defs.windoor.window.width_max],
        door_height: [defs.door.heightMin, 1e3], window_height: [defs.window.heightMin, 1e3]
    } : group === 'doors' ? {width: [defs.door.widthMin, defs.door.widthMax], height: [defs.door.heightMin, 1e3]}
        : {width: [defs.window.widthMin, defs.window.widthMax], height: [defs.window.heightMin, 1e3]};

    // The editor draws the leaves of these doors as thick as those of a usual door, whatever their "depth" is.
    const FIXED_LEAVES = /^door_(garage|penal|system)/;
    // Sliding doors run in two or three layers.
    function layersOf({type, depth}) {
        const leaves = Number(type.match(/^door_system.*_x(\d)$/)?.[1]) || 1, count = leaves === 4 ? 2 : leaves;
        return {count, thickness: count === 3 ? 2 * defs.door.depth + depth + 4 : count === 2 ? 2 * defs.door.depth + 2 : depth};
    }
    // How far an opening can stand from the middle of its wall.
    const playOf = (wall, hole) => Math.max((wall.depth - layersOf(hole).thickness) / 2, 0);
    // The editor draws a sliding system in any wall, so this is no mistake, but somebody has to know.
    function warnOfLayers(wall, hole, notices) {
        const {count, thickness} = layersOf(hole);
        if (count > 1 && thickness > wall.depth) notices.push(`Opening "${hole.id}" sticks out of its wall: ${count} layers of doors need ${round(thickness)} cm, and the wall is ${round(wall.depth)} cm thick.`);
    }

    // Fields that belong together, and the limits. "edited" are the fields to look at: older plans have openings of other sizes.
    // A balcony block is a window and a door side by side, so some of its fields follow from others.
    function completeOpening(hole, edited) {
        const has = key => edited.includes(key), what = `Opening "${hole.id}"`;
        if (hole.type === 'windoor') {
            if (['width', 'window_width', 'door_width'].some(has)) {
                if (!has('window_width') && !has('door_width')) hole.window_width = hole.width - hole.door_width;
                else if (!has('width')) hole.width = hole.window_width + hole.door_width;
                if (!same(hole.width, hole.window_width + hole.door_width)) throw new Error(`${what}: "width" is "window_width" and "door_width" together.`);
                edited = [...edited, 'window_width'];
            }
            if (has('opening') && !has('door_position')) hole.door_position = hole.opening.at(-1);
            else if (has('door_position') && !has('opening')) hole.opening = hole.opening[0] + '-' + hole.door_position;
            if (hole.opening.at(-1) !== hole.door_position && (has('opening') || has('door_position'))) throw new Error(`${what}: "door_position" is the last letter of "opening".`);
        }
        return edited;
    }
    function fitOpening(wall, hole, edited) {
        const has = key => edited.includes(key), what = `Opening "${hole.id}"`;
        for (const [key, [least, most]] of Object.entries(limitsOf(hole))) {
            if (edited.includes(key) && !(hole[key] >= least && hole[key] <= most)) throw new Error(`${what}: "${key}" would be ${round(hole[key])} cm. The editor allows ${least} to ${key.endsWith('height') ? params.total_height : most} cm.`);
        }
        const top = (hole.type === 'windoor' ? hole.door_height : hole.height) + (Number(hole.floor_height) || 0);
        if (['height', 'floor_height', 'door_height'].some(has) && hole.type !== 'ventHole' && top > params.total_height) throw new Error(`${what} would end ${round(top)} cm above the floor, and the room is ${params.total_height} cm high.`);
        if (hole.type === 'windoor' && hole.window_height > hole.door_height) throw new Error(`${what}: the window cannot be higher than the door.`);
        if (has('depth') && FIXED_LEAVES.test(hole.type) && hole.depth !== defs.door.depth) throw new Error(`${what}: the editor always draws the leaves of "${hole.type}" ${defs.door.depth} cm thick, so "depth" cannot be ${round(hole.depth)}. Leave it out.`);
        if (has('depth') && hole.depth > wall.depth) throw new Error(`${what} would be ${round(hole.depth)} cm thick. It cannot be thicker than its ${round(wall.depth)} cm wall. Pass a smaller "depth" for the opening.`);
        if (has('position') || has('offset')) {
            const play = playOf(wall, hole), side = Math.sign(hole.offset);
            if (!has('offset')) hole.offset = {l: -play, r: play, c: 0}[hole.position];
            else if (!has('position')) hole.position = side < 0 ? 'l' : side ? 'r' : 'c';
            else if (hole.position !== (side < 0 ? 'l' : side ? 'r' : 'c')) throw new Error(`${what}: "offset" is negative for the position "l", positive for "r" and 0 for "c".`);
            if (Math.abs(hole.offset) > play + 0.01) throw new Error(`${what} can stand at most ${round(play)} cm from the middle of its ${wall.depth} cm wall.`);
        }
        const overlap = ['p1d', 'width', 'window_width', 'door_width'].some(has) && Object.values(wall.holes).find(other => ![hole, twinOf(wall, hole)].includes(other) && Math.abs(other.p1d - hole.p1d) < (other.width + hole.width) / 2 - 0.01);
        if (overlap) throw new Error(`${what} would overlap "${overlap.id}".`);
    }

    // The bends of a line are free points. Its ends belong to the devices, and so does the way it goes from point to point.
    function moveBends(given, before) {
        const isAlike = (vertex, own) => formOf(vertex) === 'an object' && same({...vertex, point: 0}, {...own, point: 0}) && isPoint(vertex.point) && (own.type === 'node' || same(position(vertex.point), position(own.point)));
        if (!Array.isArray(given) || given.length !== before.vertexes.length || !given.every((vertex, i) => isAlike(vertex, before.vertexes[i]))) {
            throw new Error(`"vertexes" of "${before.id}" can only change the "point" of its bends, those of type "node". Pass the whole list. To join the line to other devices, delete it and use connect.`);
        }
        const moved = before.vertexes.map((own, i) => {
            if (own.type !== 'node') return own;
            const {x, y} = given[i].point;
            checkPlace({x, y}, 'vertexes.point');
            return {...own, point: {...own.point, x, y}};
        });
        const isMoved = i => !same(position(moved[i].point), position(before.vertexes[i].point));
        for (const [i, row] of (before.matrix || []).entries()) {
            const j = row.findIndex((pair, j) => pair && j > i && (isMoved(i) || isMoved(j)) && LIB.distance(moved[i].point, moved[j].point) < 1);
            if (j !== -1) throw new Error(`Bends "${moved[i].id}" and "${moved[j].id}" would be in one place. To leave a bend out, delete the line and use connect.`);
        }
        return moved;
    }

    // Another cable on the same route. Each device keeps the lines that are joined to it under the type of the cable.
    function retype(id, type) {
        const line = record('cables_socket', id), lining = line.getLining(), was = line.type, title = type => `"${type}" (${lining.tools_names?.[type] || toolTitle(type)})`;
        if (!lining.tools.includes(type)) throw new Error(`"${type}" is not a type of cables_socket.` + suggest(type, other => lining.tools.includes(other)));
        if (![lining.tools_power, lining.tools_lowcurrent, lining.tools_earth].some(tools => tools.includes(was) && tools.includes(type))) {
            throw new Error(`${title(was)} cannot become ${title(type)}: they go to different devices. Delete the cable and use connect.`);
        }
        const ends = Object.keys(line.items).filter(end => line.items[end] !== 'node').map(end => [end, line.getItem(end)]), field = lining.name_object_lines, key = lining.names_line_id_by_tool[type];
        for (const [end, target] of ends) {
            if (!ITEMS[target?.props?.id]) throw new Error(`The cable ends at "${end}", which is not a device. Delete the cable and use connect.`);
            const other = (socketsGroup.getSocketById(end, target)?.[field] || target.props[field])?.[key];
            if (other && !lining.is_multi(target) && other !== id) throw new Error(`"${end}" already has ${title(type)}.`);
        }
        for (const [end, target] of ends) {
            lining.unset_tree_id(target, end, was, id);
            lining.set_tree_id(target, end, id, type);
        }
        line.type = type;
    }

    // The devices of a frame as an agent gives them.
    const POST_FIELDS = ['id', 'name', 'layer', 'center', 'center_moving', 'distance'];
    function checkPosts(given) {
        if (!Array.isArray(given) || !given.length || given.some(post => formOf(post) !== 'an object')) {
            throw new Error('"socket_group" is the list of all devices of a frame, left to right: [{"name": "socket"}, {"name": "light_switch"}]. Pass a device that is there already with its "id".');
        }
        for (const post of given) {
            if (typeof post.name !== 'string' || !Object.hasOwn(global_tools, post.name) || !socketsGroup.is_allow(post.name)) throw new Error(`"${post.name}" cannot be placed in a frame.` + suggest(post.name, other => socketsGroup.is_allow(other)));
            refuseUnknown('A device of a frame has', post, ['id', 'name', 'layer'], [...POST_FIELDS, ...lineFields()]);
            if (![undefined, 1, 2].includes(post.layer)) throw new Error('"layer" of a device is 1 or 2: the row of the frame.');
        }
        if (given.length > socketsGroup.max_count) throw new Error(`A frame holds at most ${socketsGroup.max_count} devices, not ${given.length}.`);
    }

    // The new devices of a frame. A line is joined to the ID of a device, so one with a line has to stay and to take the same lines.
    function changePosts(given, {id: frame, socket_group: own}) {
        if (!own) throw new Error(`"${frame}" is not a frame of sockets or switches.`);
        checkPosts(given);
        const posts = given.map(post => {
            const old = own.find(({id}) => id === post.id), wrong = lineFields().find(key => key in post && !same(post[key] || {}, old?.[key] || {}));
            if (wrong) throw new Error(`"${wrong}" lists the lines that are joined to ${old ? `post "${old.id}"` : 'a device, and a new one has none'}. Use connect or delete_objects.`);
            return {...old, name: post.name, id: post.id ?? LIB.id(), ...('layer' in post && {layer: post.layer})};
        });
        for (const {id} of posts) {
            if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new Error(`${JSON.stringify(id)} is not an ID of a post. Leave it out for a new device.`);
            if (posts.filter(post => post.id === id).length > 1) throw new Error(`Two posts have the ID "${id}". Leave the ID out for a new device.`);
        }
        for (const old of own) {
            const now = posts.find(({id}) => id === old.id), why = now?.name === old.name ? '' : refusesLines(`${frame}|s|${old.id}`, old.name, now?.name);
            if (why) throw new Error(`Post "${old.id}" (${toolTitle(old.name)}) has a cable, so it cannot be ${now ? `turned into "${now.name}" (${toolTitle(now.name)}): ${why}` : 'removed'}. Delete the cable first, or pass the post as it is, with its "id".`);
        }
        return posts;
    }

    // Why a device with these lines cannot be replaced: a power cable does not go to a television outlet, nor two groups of lamps to a single switch.
    function refusesLines(post, was, name) {
        const joined = LINES.filter(collection => Object.values(storages()[collection]).some(line => post in (line.items || {})));
        if (!joined.length) return '';
        const kinds = [cabling_socket.sockets_power_in_group, cabling_socket.sockets_lowcurrent_in_group, cabling_socket.switches_in_group];
        if (!kinds.some(kind => kind[was] && kind[name]) || [was, name].includes('socket_thermo')) return 'it takes other cables';
        const groups = Object.values(CABLES).filter(line => post in line.items), keys = cabling.switches_list[name] || 0;
        if (groups.length > keys) return `it has ${keys} keys for ${groups.length} groups of lamps`;
        // The core gives groups other keys when theirs are gone, and forgets the keys on a dimmer.
        const keyOf = group => group.control_keys?.[post] || 0, last = keys > 3 ? 1 : keys, lost = groups.find(group => keyOf(group) > last);
        return lost ? `group ${lost.control_number} is on key ${keyOf(lost)}, and it has ${last}. Give the group another key with set_light_group first` : '';
    }

    // How far devices reach above the ceiling, or hang below the floor.
    const excessOf = ids => new Map(ids.filter(id => ITEMS[id]?.props.over_floor).map(id => [id, mountingHeights.excess(ITEMS[id])]));
    const depthsOf = ids => new Map(ids.map(id => [id, ITEMS[id]?.props.over_floor?.from_ceiling?.distance]));

    // A height set by an agent must not end up above the ceiling: the cable would be counted up to it. "before" is the excess that was
    // there already, for example because the ceiling has come down.
    function checkHeights(ids, before = new Map(), hung = new Map()) {
        for (const id of ids) {
            const mark = ITEMS[id].props.over_floor?.from_ceiling, clear = mountingHeights.clearHeight(ITEMS[id]);
            if (mark && mark.distance > clear && mark.distance !== hung.get(id)) throw new Error(`"${id}" would be under the floor: the ceiling is ${round(clear)} cm above it.`);
        }
        if (ids.length) mountingHeights.settle();
        for (const [id, excess] of excessOf(ids)) {
            if (excess <= Math.max(before.get(id) || 0, 0) + 0.01) continue;
            const item = ITEMS[id], {name, self_height} = item.props, highest = round(mountingHeights.highest(item));
            throw new Error(`"${name}" (${toolTitle(name)}) would be above the ceiling: ${round(mountingHeights.heightOf(item))} cm from the floor, and the room is ${params.total_height} cm high from slab to ceiling. `
                + (highest >= 0 ? `Pass {"over_floor": {"value": …}} with at most ${highest} cm.` : `It is ${self_height} cm high itself, so it does not fit here at any height.`));
        }
    }

    // Both heights were given, and the ceiling is not where the caller thought.
    function checkMount(id, {value, from_ceiling}) {
        if (from_ceiling && value !== undefined && Math.abs(Number(value) - Number(ITEMS[id].props.over_floor.value)) > 0.1) throw twoHeights();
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

    const into = degrees => ({x: Math.sin(degrees * Math.PI / 180), y: -Math.cos(degrees * Math.PI / 180)}); // from the wall into the room
    const turn = (a, b) => Math.abs((a - b + 540) % 360 - 180);

    // The faces of walls that have the point in front of them or behind them.
    function facesFrom(p, rooms) {
        return Object.values(rooms).flatMap(({id, edges}) => (edges || []).flatMap(edge => {
            const projection = LIB.projection(p, edge), side = edge.room_side || edge.face;
            if (!projection || !side) return [];
            const angle = (LIB.lineAngle(edge) + (side === 'r' ? 180 : 0)) % 360, {x, y} = into(angle);
            return [{id_room: id, projection, angle, distance: LIB.distance(p, projection), at: away => ({x: projection.x + away * x, y: projection.y + away * y})}];
        }));
    }

    // The space of a device in front of its wall: how far from the face, and how far to either side. Half a centimetre is allowed everywhere.
    // "slack" makes it smaller still.
    function spaceLimits({away, half, deep, slack = 0}) {
        const side = Math.max(half - 0.5, 0.02) - slack;
        return [[1 + slack, Math.max(away + deep / 2 - 0.5, 1.03) - slack], [-side, side]];
    }

    // Whether a device at this place would go through a wall: a face of a room passes through its outline, which is taken from 1 cm in front of its own
    // wall and half a centimetre smaller.
    function isBlocked(place, rooms, size) {
        const out = into(place.angle), along = into(place.angle + 90), start = place.at(0), limits = spaceLimits(size).map(([low, high]) => [low + 1e-6, high - 1e-6]);
        const seen = p => [out, along].map(axis => dot({x: p.x - start.x, y: p.y - start.y}, axis));
        return Object.values(rooms).some(({edges}) => (edges || []).some(({p1, p2}) => {
            const a = seen(p1), b = seen(p2);
            let from = 0, to = 1; // the part of the face that is inside
            for (const [i, [low, high]] of limits.entries()) {
                const step = b[i] - a[i];
                if (Math.abs(step) < 1e-9) {
                    if (a[i] <= low || a[i] >= high) return false;
                    continue;
                }
                const ends = [(low - a[i]) / step, (high - a[i]) / step];
                from = Math.max(from, Math.min(...ends));
                to = Math.min(to, Math.max(...ends));
            }
            return to - from > 1e-9;
        }));
    }

    // Wall-mounted symbols touch the nearest room edge and turn to face the room. For a device that is on a wall already, "own" is its angle and its
    // distance from the face, now ("was") and after the change ("away"). Its centre can be inside the wall, so a device that only slides along stays on its side, and in the middle of a partition too.
    function snapToWall(p, rooms, own) {
        const found = facesFrom(p, rooms).map(face => ({...face, far: own ? Math.min(...[own.was, own.away].map(away => LIB.distance(p, face.at(away)))) : 0}));
        const isOwn = ({angle}) => own && turn(angle, own.angle) < 1, near = found.filter(({distance}) => distance <= 60).sort((a, b) => a.distance - b.distance);
        if (!near.length) throw new Error(`No room wall within 60 cm of (${p.x}, ${p.y}). This object has to be placed at a wall of a closed room.`);
        const alike = near.filter(({distance}) => distance - near[0].distance < 0.01), slide = near.find(place => isOwn(place) && place.far < 0.5), best = slide || alike.find(isOwn);
        if (own && isBlocked(best || near[0], rooms, own)) {
            throw new Error(`At (${round(p.x)}, ${round(p.y)}) the object, ${round(own.half * 2)} cm wide, would go through another wall: it does not fit into this corner. Pass a point farther along the wall where it belongs.`);
        }
        if (!best && alike.some(({angle}) => turn(angle, near[0].angle) > 179)) {
            throw new Error(`(${round(p.x)}, ${round(p.y)}) is in the middle of a wall, so the object could be on either side of it. Pass a point nearer to the room where it belongs.`);
        }
        return best || near[0];
    }

    // The core looks for the wall of a device of the original plan among the rooms before the renovation. On their own sheet they are up to date, also when there are none.
    const roomsOf = props => props.plan?.a && (plan === 'a' || Object.keys(ROOMS1).length) ? ROOMS1 : ROOMS2;

    // How wide and deep a device is drawn. The core stores another size for a frame when it has two rows or only the upper one.
    function sizeOf({name, width, height, socket_group: posts}, item) {
        const {group, ...drawn} = global_tools[name];
        if (group === 'lights') ({width, height} = drawn); // their picture is never resized
        if (name !== 'socket_group') return {width: width * (item.width_k || 1), depth: height * (item.height_k || 1)};
        const image = socketsGroup.get_image(posts), {w, h} = image.bbox(svg);
        image.remove();
        return {width: w, depth: h};
    }

    // The core moves an item to any place it is told. One that hangs on a wall has to stay on a wall, at its distance
    // from it, or it would vanish from the elevations. A deeper one grows into the room. "before" is its record before the change.
    function keepAtWall(item, before) {
        if (turn(item.angle, before.angle) > 0.01) throw new Error(`"${item.id}" is on a wall and turns with it, so "angle" cannot be changed. Move it by its "pc".`);
        const [now, old] = [item, before].map(one => sizeOf(one, ITEMS[item.id])), deeper = (now.depth - old.depth) / 2, was = into(before.angle), from = before.projection, rooms = roomsOf(item);
        const isMoved = item.pc.x !== before.pc.x || item.pc.y !== before.pc.y, isBigger = deeper > 0.01 || now.width - old.width > 0.01;
        if (before.slope_side && (isMoved || isBigger)) throw new Error(`"${item.id}" is on the reveal of an opening, and nobody can tell here whether it would fit. The user can change it in the editor.`);
        const far = from && dot({x: before.pc.x - from.x, y: before.pc.y - from.y}, was);
        if (!isMoved) {
            if (Math.abs(deeper) > 0.01) item.pc = {x: item.pc.x + deeper * was.x, y: item.pc.y + deeper * was.y};
            if (!from || before.slope_side) return;
            if (Boolean(item.plan?.a) !== Boolean(before.plan?.a) && !facesFrom(before.pc, rooms).some(({projection, angle}) => turn(angle, before.angle) < 1 && LIB.distance(projection, from) < 1)) {
                throw new Error(`"${item.id}" hangs on a wall that is not there on the other sheets. Pass the "pc" of its new place as well.`);
            }
            // It gets bigger where it is. One that the user has put into a corner may stay there.
            const place = {angle: before.angle, at: away => ({x: from.x + away * was.x, y: from.y + away * was.y})};
            if (isBigger && isBlocked(place, rooms, {away: far + deeper, half: now.width / 2, deep: now.depth}) && !isBlocked(place, rooms, {away: far, half: old.width / 2, deep: old.depth})) {
                throw new Error(`"${item.id}" would be ${round(now.width)} cm wide and ${round(now.depth)} cm deep and go through another wall. Pass a "pc" with more room as well.`);
            }
            return;
        }
        const away = from ? far + deeper : now.depth / 2 - (global_tools[item.name].offset || 0);
        const {projection, angle, id_room, at} = snapToWall(item.pc, rooms, {angle: before.angle, away, was: from ? far : away, half: now.width / 2, deep: now.depth});
        Object.assign(item, {projection, angle, id_room, pc: at(away)});
        checkPlace(item.pc, 'pc');
    }

    // ---- walls and what hangs on them ----

    const dot = (a, b) => a.x * b.x + a.y * b.y;
    function axesOf({p1, p2}) {
        const length = LIB.distance(p1, p2), u = {x: (p2.x - p1.x) / length, y: (p2.y - p1.y) / length};
        return {length, u, n: {x: -u.y, y: u.x}};
    }

    // How far a point is from a face, across it and behind its end.
    function offsetFrom(p, face) {
        const {length, u, n} = axesOf(face), from = {x: p.x - face.p1.x, y: p.y - face.p1.y}, along = dot(from, u);
        return {beside: Math.abs(dot(from, n)), behind: Math.max(0, -along, along - length)};
    }
    // The distance, or nothing when it is not at this face. The core allows half a centimetre on either axis, so a little more on a slanting face.
    function gapTo(p, face) {
        const {beside, behind} = offsetFrom(p, face);
        return beside < 1 && behind <= 0.75 ? Math.hypot(beside, behind) : undefined;
    }
    // How far a point is from the surface of a wall or a column. Where the core draws no face, as another object has the same one, the whole side tells where it is. But
    // it can also draw a face elsewhere: the corner of a box pulls the end of a wall to itself.
    function gapToSurface(p, drawn, sides) {
        const isDrawnHere = drawn.some(face => (({beside, behind}) => beside < 1 && behind === 0)(offsetFrom(p, face)));
        const gaps = [...drawn, ...isDrawnHere ? [] : sides].map(face => gapTo(p, face)).filter(gap => gap !== undefined);
        return gaps.length ? Math.min(...gaps) : undefined;
    }

    // Where on a wall a device hangs: on one of its two sides, on a free end, or nowhere. "pieces" are what stands of the wall as the core has drawn it:
    // a demolished section gives it more ends, and in a corner a face can be longer or shorter than the wall. "end" is an end of the whole wall, and "gap" is
    // the distance of the device from this face.
    function placeOn(item, wall, pieces = [wall]) {
        const {length, u, n} = axesOf(wall), seen = p => dot({x: p.x - wall.p1.x, y: p.y - wall.p1.y}, u), out = into(item.angle);
        const along = seen(item.projection), across = dot({x: item.projection.x - wall.p1.x, y: item.projection.y - wall.p1.y}, n), side = Math.sign(across);
        const isAtSide = Math.abs(Math.abs(across) - wall.depth / 2) <= 1 && dot(out, n) * side >= 0.9, isAtEnd = Math.abs(across) <= wall.depth / 2 + 1;
        const places = pieces.flatMap(({p1, p2, faces, ends, sides, tips}) => {
            const [from, to] = [seen(p1), seen(p2)].sort((a, b) => a - b), behind = Math.max(0, from - along, along - to);
            const gap = !isAtSide ? undefined : faces ? gapToSurface(item.projection, faces, sides) : behind <= 1 ? Math.hypot(Math.abs(across) - wall.depth / 2, behind) : undefined;
            if (gap !== undefined) return [{along, across: side * wall.depth / 2, side, gap}];
            const at = !isAtEnd ? undefined : dot(out, u) <= -0.9 && Math.abs(along - from) <= 1 ? from : dot(out, u) >= 0.9 && Math.abs(along - to) <= 1 ? to : undefined;
            if (at === undefined) return [];
            // In a corner the end goes across at an angle, or there is none. Only a record that is not drawn has a square one.
            const isHere = ({p1, p2}) => Math.abs((seen(p1) + seen(p2)) / 2 - at) <= 2;
            const far = ends ? gapToSurface(item.projection, ends.filter(isHere), tips.filter(isHere)) : Math.hypot(along - at, Math.max(0, Math.abs(across) - wall.depth / 2));
            return far === undefined ? [] : [{along, across, end: Math.abs(at) < 0.01 ? 'p1' : Math.abs(at - length) < 0.01 ? 'p2' : undefined, gap: far}];
        });
        return places.sort((a, b) => a.gap - b.gap)[0];
    }

    // The walls of the original plan and what the core has drawn on the later sheets. Take it before an edit: it does not need the rooms to be closed.
    const drawnNow = bridge => ({walls: bridge.standing(), columns: bridge.columns(), originals: bridge.originals(), inRooms: new Set(onWalls().filter(({key, isFacing}) => isFacing && key.startsWith('c ')).map(({id}) => id))});
    const standingFor = (item, walls, drawn) => Object.values(walls).filter(({child}) => !child).map(wall => ({wall, place: placeOn(item, wall, drawn.walls.filter(({id}) => id === wall.id))})).filter(({place}) => place);
    // The columns whose outer side a device is on, the nearest one first. Gypsum boxes are not in the original plan, and nothing new covers a column there.
    function columnsOf(item, {columns, originals}, isLater = !item.plan?.a) {
        const out = into(item.angle), isOutside = (face, {pc}) => {
            const {n} = axesOf(face), side = Math.sign(dot({x: face.p1.x - pc.x, y: face.p1.y - pc.y}, n));
            return dot(out, n) * side >= 0.9;
        };
        return (isLater ? columns : originals.columns).filter(({role}) => role === 'pillar' || !item.plan?.a).flatMap(column => {
            const gap = gapToSurface(item.projection, ...[column.faces, column.sides].map(faces => faces.filter(face => isOutside(face, column))));
            return gap === undefined ? [] : [{id: column.id, gap}];
        }).sort((a, b) => a.gap - b.gap);
    }

    // The walls that a device hangs on, and where. A new partition can stand in the place of a demolished wall. Then a device of the original plan belongs to the
    // old one, and any other to the new one. When it hangs on a column, it does not belong to a wall that only ends beside it.
    function wallsOf(item, walls, drawn) {
        const column = columnsOf(item, drawn)[0]?.gap, isNearer = ({place}) => column === undefined || place.gap <= column + 0.01;
        const onWhole = some => some.map(({id, ...drawing}) => ({wall: walls[id], place: placeOn(item, walls[id], [drawing])})).filter(({place}) => place).filter(isNearer);
        if (item.plan?.a) return onWhole(drawn.originals.walls.filter(({id}) => walls[id]));
        const standing = standingFor(item, walls, drawn).filter(isNearer);
        return standing.length || (column !== undefined || drawn.inRooms.has(item.id)) ? standing : onWhole(Object.values(walls).filter(({child}) => !child));
    }

    // The devices that hang on a wall or a column, once in the drawing of the original plan and once in that of the later sheets. It does not need the rooms to be closed.
    const hangingItems = () => Object.values(ITEMS).filter(({props}) => global_tools[props?.name]?.anchor === 'wall' && !props.slope_side && isPoint(props.projection)).flatMap(({props}) => [
        ...props.plan?.a ? [{id: props.id, props, drawing: 'a'}] : [],
        ...!props.demount && (!props.plan?.a || Object.keys(props.plan).some(sheet => sheet !== 'a' && props.plan[sheet])) ? [{id: props.id, props, drawing: 'c'}] : []
    ]);

    // Those that a wall or a column holds now.
    function heldNow(bridge) {
        const {walls} = bridge.copy(), drawn = drawnNow(bridge);
        return hangingItems().filter(({props, drawing}) => columnsOf(props, drawn, drawing === 'c').length || (drawing === 'a' ? drawn.originals.walls.some(({id, ...wall}) => placeOn(props, walls[id], [wall])) : standingFor(props, walls, drawn).length));
    }
    // What walls and columns cover of the space of each of them ("inside") and just around it, and the area of a strip
    // as wide as SLACK along its outline. The core leaves a face as it is when a wall only lies over it, and in a room that is not closed nothing else tells.
    function coveredNow(bridge) {
        const corners = ({sides}) => sides.map(({p1}) => p1), outlines = walls => walls.map(({outline}) => outline), first = bridge.originals();
        const bodies = {a: [...outlines(first.walls), ...first.columns.map(corners)], c: [...outlines(bridge.standing()), ...bridge.columns().map(corners)]};
        return new Map(hangingItems().map(({id, drawing}) => {
            const [inside, around] = [0, -0.01].map(slack => {
                const [place, size] = spaceOf(ITEMS[id], slack);
                return bodies[drawing].map(body => cutTo(body, place, size)).filter(shape => shape.length > 2);
            });
            const [[near, far], [left, right]] = spaceLimits(spaceOf(ITEMS[id])[1]);
            return [`${drawing} ${id}`, {inside, around, strip: SLACK * 2 * (far - near + right - left)}];
        }));
    }
    // How many square centimetres "now" covers that "before" did not, apart from a strip as wide as coordinates can move by themselves.
    function newlyCovered(before, now) {
        if (!now.inside.length || JSON.stringify(before.inside) === JSON.stringify(now.inside)) return 0;
        const steps = [-SLACK, 0, SLACK], old = before.around.flatMap(shape => steps.flatMap(x => steps.map(y => shape.map(p => [p[0] + x, p[1] + y]))));
        return areaOf([...now.inside, ...old]) - areaOf(old);
    }
    // What of an outline lies in the space of a device, as points [out of the wall, along it].
    function cutTo(outline, place, size) {
        const axes = [into(place.angle), into(place.angle + 90)], start = place.at(0);
        let shape = outline.map(p => axes.map(axis => dot({x: p.x - start.x, y: p.y - start.y}, axis)));
        for (const [axis, [low, high]] of spaceLimits(size).entries()) for (const beyond of [p => low - p[axis], p => p[axis] - high]) {
            shape = shape.flatMap((p, i) => {
                const q = shape[(i + 1) % shape.length], [a, b] = [p, q].map(beyond), cut = a * b < 0 ? [p.map((value, k) => value + (q[k] - value) * a / (a - b))] : [];
                return a <= 0 ? [p, ...cut] : cut;
            });
        }
        return shape;
    }
    // The area that shapes cover together. Between two neighbouring corners or crossings of their edges the covered length changes evenly, so its middle tells the area there.
    function areaOf(shapes) {
        const edgesOf = shape => shape.map((p, i) => [p, shape[(i + 1) % shape.length]]), edges = shapes.flatMap(edgesOf);
        const crossings = edges.flatMap(([a, b], i) => edges.slice(i + 1).flatMap(([c, d]) => {
            const [r, s] = [[b[0] - a[0], b[1] - a[1]], [d[0] - c[0], d[1] - c[1]]], across = r[0] * s[1] - r[1] * s[0], t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / across;
            return Math.abs(across) > 1e-12 && t > 0 && t < 1 ? [a[1] + t * r[1]] : [];
        }));
        const stops = [...edges.map(([p]) => p[1]), ...crossings].sort((a, b) => a - b);
        return stops.slice(1).reduce((area, to, i) => {
            const from = stops[i], middle = (from + to) / 2;
            if (to - from < 1e-9) return area;
            const spans = shapes.flatMap(shape => {
                const cuts = edgesOf(shape).filter(([p, q]) => p[1] > middle !== q[1] > middle).map(([p, q]) => p[0] + (q[0] - p[0]) * (middle - p[1]) / (q[1] - p[1])).sort((a, b) => a - b);
                return cuts.flatMap((cut, k) => k % 2 ? [[cuts[k - 1], cut]] : []);
            }).sort((a, b) => a[0] - b[0]);
            let reached = -Infinity, length = 0;
            for (const [low, high] of spans) if (high > reached) {
                length += high - Math.max(low, reached);
                reached = high;
            }
            return area + length * (to - from);
        }, 0);
    }
    // The devices that were held and are still there, but that nothing holds any more.
    function looseSince(held, bridge) {
        const still = new Set(heldNow(bridge).map(({id, drawing}) => `${drawing} ${id}`));
        return held.filter(({id, drawing}) => ITEMS[id] && !still.has(`${drawing} ${id}`));
    }

    // The devices on a wall go with it when it moves, turns or gets thicker, and those on the reveal of an opening with the opening.
    // The core does this only while the user drags. "moved" are pairs of records of a wall, before and after, and "walls" are all of them before, as
    // they are drawn now.
    // Returns the IDs of the devices.
    function moveWithWalls(items, moved, walls, bridge) {
        const drawn = drawnNow(bridge), next = {...walls, ...Object.fromEntries(moved.map(([, after]) => [after.id, after]))};
        return Object.values(items).filter(item => {
            if (global_tools[item.name]?.anchor !== 'wall' || !isPoint(item.projection) || !isPoint(item.pc)) return false;
            const own = item.slope_side ? [] : wallsOf(item, walls, drawn);
            const isMoved = moved.some(([before, after]) => {
                if (item.slope_side) return moveOnReveal(item, before, after);
                const place = own.find(({wall}) => wall.id === before.id)?.place;
                return place && moveOnFace(item, before, after, place, next);
            });
            if (isMoved) delete item.center3d;
            return isMoved;
        }).map(({id}) => id);
    }

    // The core reads the devices while it still has the old rooms, and may put a device back to the edge where a room was. With the new rooms it stays.
    function rebuildRooms(document, devices, bridge) {
        const place = ({pc, projection}) => [position(pc), position(projection)];
        bridge.restore(document);
        bridge.drawWithRooms();
        const now = bridge.copy(), strayed = devices.filter(id => now.items[id] && !same(place(now.items[id]), place(document.items[id])));
        if (!strayed.length) return;
        for (const id of strayed) {
            const {pc, projection, angle} = document.items[id];
            Object.assign(now.items[id], {pc, projection, angle});
            delete now.items[id].center3d;
        }
        bridge.restore(now);
        bridge.drawWithRooms();
    }

    function moveOnFace(item, before, after, {along, side, end, across}, walls) {
        if (before.depth === after.depth && ['p1', 'p2'].every(end => same(position(before[end]), position(after[end])))) return false;
        const was = axesOf(before), now = axesOf(after);
        const shift = end => ({x: after[end].x - before[end].x, y: after[end].y - before[end].y}), isAlong = same(shift('p1'), shift('p2')), isParallel = dot(was.u, now.u) > 0.9999;
        // Demolished sections are measured from the first end, and so are the ends that they leave.
        const place = end ? (end === 'p1' ? 0 : now.length) : !side || isAlong || same(before.p1, after.p1) ? along : same(before.p2, after.p2) ? now.length - (was.length - along)
            : isParallel ? dot({x: item.projection.x - after.p1.x, y: item.projection.y - after.p1.y}, now.u) : along;
        // In a corner the face can be longer than the wall. Then the drawing tells whether it still holds the device.
        const isJoined = end => Object.values(walls).some(other => other.id !== after.id && !other.child && ['p1', 'p2'].some(key => LIB.arePointsEqual(other[key], after[end], 2)));
        // That is the drawing of the later sheets, so nothing of the original plan may get farther behind the end than it was.
        const isFree = end => !item.plan?.a && isJoined(end);
        if (-place > Math.max(0, -along) + 0.01 && !isFree('p1') || place - now.length > Math.max(0, along - was.length) + 0.01 && !isFree('p2')) throw new Error(`Wall "${before.id}" would end before "${item.id}" (${toolTitle(item.name)}), which hangs on it. Move or delete the device first.`);
        const beside = side ? side * after.depth / 2 : across, projection = {x: after.p1.x + place * now.u.x + beside * now.n.x, y: after.p1.y + place * now.u.y + beside * now.n.y};
        const away = {x: item.pc.x - item.projection.x, y: item.pc.y - item.projection.y};
        Object.assign(item, {
            projection, angle: (item.angle + (Math.atan2(now.u.y, now.u.x) - Math.atan2(was.u.y, was.u.x)) * 180 / Math.PI + 720) % 360,
            pc: {x: projection.x + dot(away, was.u) * now.u.x + dot(away, was.n) * now.n.x, y: projection.y + dot(away, was.u) * now.u.y + dot(away, was.n) * now.n.y}
        });
        return true;
    }

    function moveOnReveal(item, before, after) {
        const was = before.holes?.[item.id_hole], now = after.holes?.[item.id_hole], end = 'p' + item.slope_side.at(-1);
        if (!was || !now) return false;
        const {u, length} = axesOf(before), {u: turned} = axesOf(after), isTurned = Math.hypot(u.x - turned.x, u.y - turned.y) * length > 0.01; // LIB.distance rounds
        const isChanged = before.depth !== after.depth || isTurned || ['depth', 'position', 'offset', 'slopes'].some(key => !same(was[key], now[key]));
        if (!isChanged && same(position(was[end]), position(now[end]))) return false;
        if (isChanged) {
            throw new Error(`"${item.id}" (${toolTitle(item.name)}) is on the reveal of opening "${was.id}", which would change. Delete the device first and place it again after that.`);
        }
        const move = p => ({...p, x: p.x + now[end].x - was[end].x, y: p.y + now[end].y - was[end].y});
        Object.assign(item, {pc: move(item.pc), projection: move(item.projection)});
        return true;
    }

    // The comment of a device points at it. Like in the editor, its text goes along with a device that is moved, and stays where it is when a wall
    // takes the device along. "places" are the centres before the change, by ID.
    function moveComments(places, isTextMoved) {
        for (const comment of Object.values(COMMENTS)) {
            const was = places[comment.id_item], now = ITEMS[comment.id_item]?.props.pc;
            if (!isPoint(was) || !isPoint(now) || same(position(was), position(now))) continue;
            comment.p = position(now);
            if (isTextMoved) comment.pc = {x: comment.pc.x + now.x - was.x, y: comment.pc.y + now.y - was.y};
            comment.draw();
        }
    }

    // The devices whose place is on the face of a wall, once for the original plan and once for the later sheets. The rooms before the renovation
    // are up to date only on their own sheet.
    function onWalls() {
        const isFacing = ({projection, angle}, rooms) => facesFrom(projection, rooms).some(face => face.distance < 1 && turn(face.angle, angle) < 25); // like placeOn
        return Object.values(ITEMS).filter(({props}) => global_tools[props?.name]?.anchor === 'wall' && !props.slope_side && isPoint(props.projection)).flatMap(({props}) => {
            const drawings = [];
            if (props.plan?.a && plan === 'a') drawings.push(['a', ROOMS1]);
            if (!props.demount && (!props.plan?.a || Object.keys(props.plan).some(sheet => sheet !== 'a' && props.plan[sheet]))) drawings.push(['c', ROOMS2]);
            return drawings.filter(([, rooms]) => Object.values(rooms).some(({edges}) => (edges || []).some(edge => gapTo(props.projection, edge) !== undefined))).map(([drawing, rooms]) => ({id: props.id, key: `${drawing} ${props.id}`, rooms, isFacing: isFacing(props, rooms)}));
        });
    }

    // Every edit cuts all coordinates to 0.001 cm, so whatever was beside a device before can come a little nearer by itself.
    const SLACK = 0.003;
    // Where a device is and how much room it takes, for isBlocked and coveredNow.
    function spaceOf(item, slack = 0) {
        const {projection: from, angle, pc} = item.props, out = into(angle), {width, depth} = sizeOf(item.props, item);
        return [{angle, at: away => ({x: from.x + away * out.x, y: from.y + away * out.y})}, {away: dot({x: pc.x - from.x, y: pc.y - from.y}, out), half: width / 2, deep: depth, slack}];
    }

    // Those of them that a wall goes through.
    const inWalls = slack => onWalls().filter(({id, rooms}) => {
        const [place, size] = spaceOf(ITEMS[id], slack);
        return isBlocked(place, rooms, size);
    });

    // Call it before an edit and the result after it, both times just after drawWithRooms: the devices that were free at their wall and are not any more.
    function watchDevices(bridge) {
        const hanging = onWalls(), held = heldNow(bridge), covered = coveredNow(bridge), cramped = new Set(inWalls().map(({key}) => key));
        return () => {
            const still = new Map(onWalls().map(({key, isFacing}) => [key, isFacing]));
            // More of it than before: what is covered anew counts against what has become free. When something has, the strips that do not count can be longer on one side.
            const buried = [...coveredNow(bridge)].filter(([key, now]) => {
                const before = covered.get(key) || {inside: [], around: []}, freed = newlyCovered(now, before);
                return newlyCovered(before, now) > freed + (freed > 1e-4 ? now.strip : 1e-4);
            }).map(([key]) => ({id: key.slice(2)}));
            // For a device that was covered in part already only the area counts.
            return [...new Set([...hanging.filter(({key, isFacing}) => !still.has(key) || isFacing && !still.get(key)), ...looseSince(held, bridge), ...inWalls(SLACK).filter(({key}) => !cramped.has(key) && !covered.get(key)?.inside.length), ...buried].map(({id}) => id))];
        };
    }

    // How many centimetres of a wall the core keeps although they are marked for demolition, or takes out although they are not. In a corner it takes out
    // the end that is inside of the other wall, and as long as that one stands nothing is missing.
    function misread(wall, standing) {
        if (wall.demount) return 0;
        const {length} = axesOf(wall), openings = Object.values(wall.holes || {}).filter(({plan, demount}) => plan === 'a' && demount);
        const marks = [...Object.values(wall.sectors || {}), ...openings].map(({p1d, width}) => [p1d - width / 2, p1d + width / 2]);
        const stay = standing.filter(({id}) => id === wall.id).map(({p1, p2}) => [seenFrom(wall, p1).along, seenFrom(wall, p2).along].sort((a, b) => a - b)), {u} = axesOf(wall);
        const isInside = along => standing.some(other => {
            if (other.id === wall.id) return false;
            const seen = seenFrom(other, {x: wall.p1.x + along * u.x, y: wall.p1.y + along * u.y});
            return seen.along > -1 && seen.along < seen.length + 1 && Math.abs(seen.beside) < other.depth / 2;
        });
        const isIn = (list, along) => list.some(([from, to]) => along > from && along < to), points = [0, length, ...[...marks, ...stay].flat().filter(along => along > 0 && along < length)].sort((a, b) => a - b);
        return points.slice(1).reduce((sum, to, i) => {
            const from = points[i], isMarked = isIn(marks, (from + to) / 2), steps = Math.ceil(to - from) || 1;
            if (isMarked !== isIn(stay, (from + to) / 2)) return sum;
            return sum + (isMarked ? to - from : (to - from) / steps * Array.from({length: steps}, (_, k) => from + (k + 0.5) * (to - from) / steps).filter(along => !isInside(along)).length);
        }, 0);
    }

    // The core can read a mark in another way than it is meant: a very narrow one takes out the whole wall, marks that overlap keep a piece, and one near
    // a corner or behind the end of a shorter wall grows or is dropped. Call it before an edit of walls and the result after it.
    function watchWalls(bridge) {
        const survey = () => {
            bridge.drawWithRooms();
            const standing = bridge.standing(), walls = Object.values(bridge.copy().walls).filter(({child}) => !child);
            return new Map(walls.map(wall => [wall.id, misread(wall, standing)]));
        };
        const before = survey();
        return () => {
            for (const [id, wrong] of survey()) if (wrong > (before.get(id) || 0) + 3) {
                throw new Error(`The editor would not show wall "${id}" as it is marked for demolition: ${round(wrong)} cm would stay or disappear against the marks. Mark wider sections that do not overlap each other or a demolished opening, and that begin at the end of the wall when they are near it.`);
            }
        };
    }

    // What the user has given a room: its names, zones and finishes.
    function contentOf(room) {
        const names = [room.name, ...(room.zones || []).map(({name}) => name)].filter(name => name && name !== 'none');
        const count = value => value && typeof value === 'object' ? Object.entries(value).reduce((sum, [key, inner]) => sum + count(inner) + (key === 'parts' ? Object.keys(inner || {}).length : 0), value.exist ? 1 : 0) : 0;
        return {names, finishes: count({...room, edges: 0, points: 0, polygon: 0}), parts: ['delimiters', 'rigels'].reduce((sum, key) => sum + Object.keys(room[key] || {}).length, 0)};
    }

    // The core knows a room again by its corners. When it does not, it makes a new one, without the name and the finishes.
    function checkRoomsKept(before, now) {
        for (const room of Object.values(before)) {
            const was = contentOf(room), is = now[room.id] ? contentOf(now[room.id]) : {names: [], finishes: 0, parts: 0};
            if (was.names.every(name => is.names.includes(name)) && ['finishes', 'parts'].every(key => is[key] >= was[key])) continue;
            throw new Error(`Room "${room.id}"${was.names[0] ? ` (${was.names[0]})` : ''} would lose its name, zones or finishes, because the editor would not know it again. Change one wall at a time, together with the ends of the walls that are joined to it. If that is refused too, the user can change the wall in the editor and name the room again.`);
        }
    }

    // Walls that get another thickness at once move all corners of a room, so they change one after another.
    function rebuildWalls(document, edits, bridge) {
        const goals = edits.map(({id, value}) => [id, value]), thick = goals.filter(([id, {depth}]) => depth !== edits.find(edit => edit.id === id).before.depth);
        const later = new Map(thick.slice(1).map(([id, {depth}]) => [id, depth])), first = Object.fromEntries(edits.map(({id, before}) => [id, before]));
        for (const [id, value] of goals) document.walls[id] = later.has(id) ? {...value, depth: first[id].depth} : value;
        rebuildRooms(document, moveWithWalls(document.items, goals.map(([id]) => [first[id], document.walls[id]]), {...document.walls, ...first}, bridge), bridge);
        for (const [id, depth] of later) {
            const next = bridge.copy(), before = next.walls[id];
            next.walls[id] = {...before, depth};
            rebuildRooms(next, moveWithWalls(next.items, [[before, next.walls[id]]], {...next.walls, [id]: before}, bridge), bridge);
        }
    }

    // What makes a record this very item: its place, its demolition, its cables, pipes and sensors. Like Item.copy() of the core, a copy leaves them
    // behind, or deleting the copy would delete what belongs to the original.
    const OWN_FIELDS = ['id', 'item_id', 'demount', 'pc', 'projection', 'angle', 'comment', 'center3d', 'icon_center', 'wall_line', 'polygon', 'edges', 'p1', 'p2', 'p3', 'p4',
        'id_room', 'id_room_zone', 'id_wall', 'id_hole', 'hole_group', 'slope_side', 'id_pillar', 'id_pillar_in', 'id_niche', 'id_ceiling', 'id_micro_room',
        'santeh_parent_id', 'santeh_parent_id_2', 'water_panel_id', 'water_sensors', 'cable_id', 'strip_light_id', 'line_strip_id', 'led_strip_id', 'ventilation_pipe_id', 'point_connection'];
    function withoutOwn(record, fields) {
        const kept = {...record};
        for (const field of [...fields, ...lineFields()]) delete kept[field];
        return kept;
    }

    const isNative = field => /^\w+$/.test(field) && new RegExp(`\\bprops\\.${field}\\b`).test(String(Item));

    // "props" are fields to set, or a whole record to copy. "posts" are further devices of the same frame.
    function createItem({name, x, y, angle = 0, width, height, props = {}}, posts = []) {
        const settings = global_tools[name], kind = settings && kindOf(name);
        if (!settings) throw new Error(`Unknown object "${name}".` + suggest(name, other => kindOf(other) === 'item'));
        if (kind !== 'item') throw new Error(`"${name}" is not an item. ` + (kind ? `Use ${COMMAND_OF[kind]}.` : 'Use divide_room, demolish, remove_finish or delete_objects.'));
        if (name !== 'socket_group' && 'socket_group' in props) throw new Error('To copy a frame with its devices, pass "socket_group" as the name.');
        const isCopy = 'id' in props || 'item_id' in props, isFrame = name === 'socket_group' || socketsGroup.is_allow(name);
        if (posts.length && !isFrame) throw new Error(`"${name}" cannot share a frame.`);
        const open = CHANGEABLE.items.filter(field => !['pc', 'angle', 'plan'].includes(field));
        refuseUnknown('Records of items have', props, open, [...open, 'name', ...Object.keys(props).filter(isNative), ...OWN_FIELDS, ...lineFields(), 'fixture_settings']);
        if (props.name !== undefined && props.name !== name) throw new Error(`"props" are of "${props.name}", not of "${name}".`);
        const wrong = !isCopy && Object.keys(props).find(field => !open.includes(field) && field !== 'name');
        if (wrong) throw new Error(`"${wrong}" of a new object cannot be set. ${['pc', 'angle'].includes(wrong) ? 'Pass x, y and angle beside "name".' : `Fields for "props": ${open.join(', ')}.`}`);
        checkModel(name, Object.keys(props));
        checkPlace({x, y}, 'x, y');
        // Some records have no size of their own, and neither does their catalogue.
        const own = !isCopy ? props : isFrame ? {} : {width: props.width || settings.width && props.width, height: props.height || settings.height && props.height}, asked = {width: width ?? own.width, height: height ?? own.height};
        const size = {width: asked.width ?? settings.width, height: asked.height ?? settings.height};
        for (const [key, value] of Object.entries(asked)) if (value !== undefined) checkValue(key, value);
        const {over_floor: mount, ...rest} = withoutOwn(props, OWN_FIELDS), given = {};
        if (posts.length) rest.socket_group = [...(rest.socket_group || [{name}]), ...posts.map(name => ({name}))];
        if (rest.socket_group) checkPosts(rest.socket_group);
        const model = {name: isFrame ? 'socket_group' : name, socket_group: rest.socket_group || [{name}]};
        if (isCopy && isFrame) delete rest.plan; // it follows from the devices
        if (rest.plan && !isFrame) {
            const known = keysOf(settings.plan);
            rest.plan = sheetsFor(Object.fromEntries(Object.entries(keysOf(rest.plan)).filter(([sheet]) => sheet in known)), {name});
        }
        for (const [key, value] of Object.entries(rest)) {
            if (!open.includes(key) || ['width', 'height', 'socket_group'].includes(key)) continue;
            given[key] = SETTINGS[key] ? SETTINGS[key](value, model) : value;
            if (!SETTINGS[key]) checkValue(key, value);
        }
        if (rest.socket_group) {
            Object.assign(rest, {plan: socketsGroup.get_plans(rest.socket_group), socket_group: rest.socket_group.map(({name, layer}) => ({name, id: LIB.id(), ...(layer && {layer})}))});
        }
        const wall = settings.anchor === 'wall' && snapToWall({x, y}, in_array(plan, ['a', 'b']) ? ROOMS1 : ROOMS2);
        const away = depth => wall.at(depth / 2 - (settings.offset || 0));
        const pose = wall ? {projection: wall.projection, angle: wall.angle, id_room: wall.id_room, pc: away(size.height)} : {pc: {x, y}, angle, id_room: roomAt({x, y})?.id};
        if (given.scale_x) rest.scale_y ??= 1;
        const item = new Item({...rest, ...given, name: rest.socket_group ? 'socket_group' : name, ...size, ...pose});
        ITEMS[item.props.id] = item;
        // A new object gets the usual sheets and settings of its kind, but a copy is like its original.
        if (isCopy && rest.plan && !isFrame) {
            for (const sheet of Object.keys(item.props.plan)) if (!(sheet in rest.plan)) delete item.props.plan[sheet];
        }
        if (isCopy && 'name' in props && name in cameras_sensors) for (const key of CAMERA_SWITCHES) if (!(key in props)) delete item.props[key];
        if (Object.entries(asked).some(([key, value]) => value !== undefined && !same(value, item.props[key]))) {
            throw new Error(isFrame ? 'The size of a frame follows from its devices. Leave out "width" and "height".' : `The editor did not keep the size of "${name}": it is ${item.props.width} × ${item.props.height} cm.`);
        }
        // The core gives a new item the height of the catalogue only when it gets no height at all.
        const place = item.props.over_floor, first = rest.socket_group && global_tools[rest.socket_group[0].name].over_floor?.value;
        if (place && first !== undefined) place.value = place.vd = first;
        if ('over_floor' in props) {
            item.props.over_floor = mountAt(mount, place, item.props);
            if (!mount.from_ceiling && 'value' in mount) delete item.props.over_floor.from_ceiling;
        }
        checkKept('items', name, given, {}, item.props);
        if (wall) {
            item.props.pc = away(item.image.bbox().h);
            item.get('points');
        }
        checkPlace(item.props.pc, 'x, y');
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

    // Two lines from the same box that meet at another point too would become one line with this box in it twice, or a ring of cables. The core refuses that only for a
    // cable that starts in the middle of a line. It also joins the cables of two lines of a board, and then one of them loses its cable without a word.
    function refuseLoops(lining, work) {
        const linesNow = () => Object.values(lining.get_trees_from_storage()), twiceIn = ({vertexes}) => vertexes.filter((vertex, i) => vertexes.findIndex(other => other.id === vertex.id) !== i).map(({id}) => id);
        // How many segments of a power line could go and leave all of its points joined.
        const ringsIn = line => {
            if (!line.type?.startsWith('wire_')) return 0;
            const group = new Map(line.vertexes.map(({id}) => [id, id])), top = id => group.get(id) === id ? id : top(group.get(id));
            return segmentsOf(line).filter(pair => {
                const [a, b] = pair.map(index => top(line.vertexes[index].id));
                group.set(a, b);
                return a === b;
            }).length;
        };
        // A loop that the user has drawn stays, but no other one may come to it.
        const count = many => linesNow().reduce((sum, line) => sum + many(line), 0), repeats = line => twiceIn(line).length, before = [count(repeats), count(ringsIn)];
        const known = new Set(linesNow().flatMap(line => twiceIn(line).map(id => line.id + ' ' + id)));
        let result;
        const [clash] = boards.clashesIn(() => { result = work(); });
        if (count(repeats) > before[0]) {
            const twice = linesNow().flatMap(line => twiceIn(line).filter(id => !known.has(line.id + ' ' + id)))[0];
            throw new Error(`This would make a loop: the line would go to ${twice ? `"${twice}"` : 'one of its points'} twice. Lead it to a device that is not fed from there yet.`);
        }
        if (count(ringsIn) > before[1]) throw new Error('This would make a loop: its ends are joined by this line already. Lead it to a device that is not fed from there yet.');
        if (clash) {
            const [one, other] = clash.map(({number, name}) => `${number}${name ? ` "${name}"` : ''}`);
            throw new Error(`This would join the cables of two lines of a board, ${one} and ${other}, and they would become one cable. If that is meant, take one of them out of its line with set_board_lines first.`);
        }
        return result;
    }

    function checkVisible(type, {target}) {
        if (type.startsWith('wire_') && target?.props && wiringLayers.hidden(target.props)) {
            throw new Error('The user has hidden lamps or sockets on the wiring sheet, and hidden objects take no cables. Ask the user to tick "Освещение" and "Розетки" there.');
        }
    }

    function drawLine(name, path, notices) {
        const lining = lineTools().find(tool => tool.name === name)?.lining;
        if (!lining) throw new Error(`Unknown line type "${name}".` + suggest(name, other => kindOf(other) === 'line'));
        const ends = path.map(end => resolveEnd(lining, end));
        if (name === 'cable' && ends.some(end => end.point)) throw new Error('A light group connects switches and lamps directly. Remove the free points from path.');
        if (name === 'freeline_arrow' && path.length > 2) throw new Error('An arrow is one straight segment. Pass two points.');
        for (const end of ends) checkVisible(name, end);
        window.tool = name;
        const explain = (index, why) => {
            throw new Error(`Cannot draw "${name}" at path[${index}]: ${notices.at(-1) || why}`);
        };
        const isBoard = end => takesOutline(lining, end);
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

    // Boards and boxes take cables at any point of their outline.
    const takesOutline = (lining, {target}) => target && lining.items_any_connections[lining.get_name_item(target)];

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

    // While the pointer of the user is over one device of a frame, the core deletes only that one, even when it deletes the wall of the frame.
    function withoutPointer(work) {
        const pointed = Object.values(ITEMS).filter(item => item.selected_socket_group).map(item => [item, item.selected_socket_group]);
        for (const [item] of pointed) item.selected_socket_group = null;
        try {
            work();
        } finally {
            for (const [item, post] of pointed) if (ITEMS[item.props.id]) item.selected_socket_group = post;
        }
    }

    function remove(name, id) {
        if (name === 'openings') {
            const owners = Object.values(WALLS).filter(wall => wall.holes?.[id]);
            if (!owners.length) throw new Error(`No opening "${id}".`);
            // Like in the editor, what is on the reveal goes with the opening, and so do the lines of a ventilation hole.
            for (const item of Object.values(ITEMS)) if (item.props.slope_side && item.props.id_hole === id) item.delete();
            for (const wall of owners) {
                const hole = wall.holes[id], twin = twinOf(wall, hole);
                if (hole.type === 'ventHole') manager_lining.item_delete(hole); else delete_rooms_slopes(wall, hole);
                if (twin) for (const mark of ['replacement', 'hasReplacement']) delete twin[mark];
                delete wall.holes[id];
            }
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
        description: 'Read complete native records. update_objects can change some of their fields, and names them when it refuses another one.',
        input: {collection, ids: list(text('Object ID'), 'Object IDs', {maxItems: 50})},
        required: ['collection', 'ids'],
        run({collection, ids}, bridge) {
            const document = bridge.copy();
            return {revision: bridge.revisionOf(document), objects: ids.map(id => {
                if (!document[collection][id]) record(collection, id); // tells what is wrong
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

    function countItems(items) {
        const found = {};
        for (const {props} of items) {
            for (const name of props.socket_group?.map(post => post.name) || [props.name]) {
                (found[name] ||= {name, title: toolTitle(name), count: 0}).count++;
            }
        }
        return Object.values(found);
    }

    // "equipment" is the list on the screen: it counts the zones of a divided room apart, under "room:zone".
    function countRooms(equipment) {
        const places = new Map();
        for (const item of Object.values(ITEMS)) {
            const {id_room, id_room_zone} = item.props, key = id_room ? id_room + ':' + (id_room_zone || id_room) : '__no_room';
            if (!places.has(key)) places.set(key, []);
            places.get(key).push(item);
        }
        return [...places].map(([key, items]) => {
            const {id_room, id_room_zone} = items[0].props, room = ROOMS2[id_room], zone = room?.zones?.find(({id}) => id === id_room_zone);
            const {sockets = {}, switches = {}, frames = {}} = equipment[key] || {};
            const isDivided = zone && room.zones.length > 1, name = zone?.name && zone.name !== 'none' ? zone.name : room && !isDivided && roomName(room);
            return {room: id_room || null, ...(id_room_zone && {zone: id_room_zone}), name: name || '', items: countItems(items), sockets, switches, frames};
        });
    }

    define('get_quantities', {
        kind: 'read',
        description: 'Quantity take-off: items by type, sockets, switches and frames, lengths of every cable and pipe type in metres, and finishes of rooms (areas of floors and ceilings, running metres along walls). For power cables, and for warm floor cables up to the thermostat, length_with_lifting_m is the calculated length and length_with_reserve_m adds the reserve of the project.',
        input: {by_room: {type: 'boolean', description: 'Also count the items, sockets, switches and frames of each room. Lines run through several rooms and are counted for the whole plan only.'}},
        run({by_room}) {
            manager_lining.project_update_length();
            const items = countItems(Object.values(ITEMS));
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
            const {sockets, switches, frames, rooms} = window.getEquipmentSummary();
            const finishes = Object.values(ROOMS2).map(room => ({room: room.id, name: roomName(room), ...finishesOf(room)})).filter(room => Object.keys(room).length > 2);
            return {items, lines: Object.values(lines), cable_reserve_percent: wiringLayers.reserve, equipment: {sockets, switches, frames}, finishes, ...(by_room && {rooms: countRooms(rooms)})};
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
            const delta = direction === 'undo' ? -1 : 1;
            let target = copy_counter, from, to = bridge.revisionOfStep(target);
            do {
                target += delta;
                [from, to] = [to, bridge.revisionOfStep(target)];
                if (!to || target > copy_counter_max_value) throw new Error(`Nothing to ${direction}.`);
            } while (from === to);
            if (!users_step && !bridge.isAgentStep(direction === 'undo' ? target + 1 : target)) {
                throw new Error(`Nothing was changed: the step to ${direction} was not made by an agent in this tab, so it may be the work of the user. Ask the user, then pass "users_step": true.`);
            }
            while (copy_counter !== target) {
                const button = document.querySelector('.footer_bar_tool.' + direction + '.available'), next = copy_counter + delta, step = storage[next];
                if (!button) throw new Error(`Nothing to ${direction}.`);
                await bridge.press(button);
                // Before the next click takes it away, what the user has done meanwhile becomes a step.
                if (next !== target) {
                    bridge.assertIdle();
                    bridge.saveUsersEdit();
                }
                if (copy_counter !== next || storage[next] !== step) throw new Error('The user has changed the drawing meanwhile, so the rest was left as it is. Read the project again.');
            }
            return {direction, sheet: bridge.activeSheet()};
        }
    });

    // ---- building ----

    const PARTITIONS = {wall_create_pgb: 'pgb', wall_create_blocks: 'blocks', wall_create_bricks: 'bricks', wall_create_gypsum: 'gypsum', wall_create_glass: 'glass', wall_create_bar: 'bar'};
    define('add_walls', {
        kind: 'edit',
        description: 'Draw walls by their centre lines. Give touching walls the same end point to join them, or end a wall on the centre line of another one. Rooms appear once walls form a closed loop.',
        input: {
            walls: list(object({
                p1: point('Start'), p2: point('End'), depth: number('Thickness. Default 10.', {minimum: 5, maximum: 100}),
                height: number('Height. Defaults to the ceiling height.', {minimum: 10, maximum: 2000})
            }, ['p1', 'p2']), 'Walls to add'),
            stage: {enum: ['existing', 'new'], description: 'existing = original plan ("init", default), new = partition to be built ("create_walls").'},
            type: {enum: ['wall', 'balcony', ...Object.keys(PARTITIONS)], description: 'balcony = balcony parapet, existing only. wall_create_* = material of a new partition, default wall_create_gypsum.'}
        },
        required: ['walls'],
        sheet: ({stage}) => stage === 'new' ? 'create_walls' : 'init',
        run({walls, stage, type}, bridge, notices) {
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
            const nameOf = ({id}) => ids.includes(id) ? `new wall ${ids.indexOf(id) + 1}` : `wall "${id}"`, checkMarks = watchWalls(bridge), lostDevices = watchDevices(bridge);
            // The core works out itself what is left of a wall that is demolished in part.
            const pairs = ids.flatMap((id, i) => Object.values(document.walls).filter(other => !other.child && !ids.slice(0, i + 1).includes(other.id)).map(other => [document.walls[id], other]));
            const checkPlaces = () => {
                for (const [wall, other] of pairs) {
                    const common = overlapOf(wall, other);
                    if (common) throw new Error(`Here ${nameOf(wall)} and ${nameOf(other)} would lie on each other for ${round(common)} cm. ${ids.includes(other.id) ? 'Pass one wall for this place.' : 'Change the wall that is there with update_objects, or end the new one where that one begins.'}`);
                }
            };
            checkPlaces();
            const joints = new Map();
            for (const [wall, other] of pairs) {
                stopAtFace(wall, other, nameOf, joints);
                stopAtFace(other, wall, nameOf, joints, !ids.includes(other.id));
            }
            for (const {wall, end, crossed} of joints.values()) {
                const isThere = partsFor(crossed, wall).some(host => {
                    const {along, beside, length} = seenFrom(host, wall[end]);
                    return along > -0.01 && along < length + 0.01 && Math.abs(Math.abs(beside) - host.depth / 2) < 0.01;
                });
                if (!isThere) throw new Error(`Several walls meet here, and ${nameOf(wall)} would end where ${nameOf(crossed)} does not reach. End the new wall at the face of the wall that it should join.`);
            }
            checkPlaces(); // the ends are in other places now
            bridge.restore(document);
            const lost = Object.values(document.walls).find(({id, child}) => !child && !WALLS[id]);
            if (lost) throw new Error(`The editor rejected these walls: it would delete ${nameOf(lost)}.`);
            checkMarks();
            const covered = lostDevices();
            if (covered.length) notices.push(`A new wall covers these devices or a part of them: ${covered.join(', ')}. Move them with update_objects.`);
            return {ids};
        }
    });

    // The stretches of a wall that stay after the renovation. Like in the core, it is cut at the ends of its demolished sections and openings, a mark reaches
    // the end of the wall when less than 3 cm are left there, and every piece with the middle of a mark is gone.
    function partsOf(wall) {
        if (wall.demount) return [];
        const {u, length} = axesOf(wall), at = along => ({x: wall.p1.x + along * u.x, y: wall.p1.y + along * u.y}), openings = Object.values(wall.holes || {}).filter(({demount}) => demount);
        const marks = [...Object.values(wall.sectors || {}), ...openings.filter(({plan}) => plan === 'a')].map(({p1d, width}) => [p1d - width / 2 < 3 ? 0 : p1d - width / 2, p1d + width / 2 > length - 3 ? length : p1d + width / 2]);
        if (!marks.length) return [wall];
        const middles = [...Object.values(wall.sectors || {}), ...openings].map(({p1d}) => at(p1d)), cuts = [0, ...marks.flat(), length].sort((a, b) => a - b);
        return cuts.slice(1).filter((end, i) => end - cuts[i] > 1.5).map(end => ({id: wall.id, depth: wall.depth, p1: at(cuts[cuts.indexOf(end) - 1]), p2: at(end)})).filter(part => !middles.some(p => LIB.isPointOnLine(p, part)));
    }

    // Two walls of the original plan meet in its drawing, whatever is demolished later. A new wall meets only what is left.
    const partsFor = (wall, other) => wall.plan === 'a' && other.plan === 'a' ? [wall] : partsOf(wall);

    // For how many centimetres two walls lie on each other. There the core finds no face of them, so no device can be put on them.
    function overlapOf(wall, other) {
        const depth = Math.max(wall.depth, other.depth);
        // Measured from either wall, or the answer could depend on which of them comes first.
        const common = (one, base) => {
            const {u, length} = axesOf(base), [a, b] = [one.p1, one.p2].map(p => ({x: p.x - base.p1.x, y: p.y - base.p1.y})).map(p => ({along: dot(p, u), beside: p.x * u.y - p.y * u.x}));
            // A whole wall can be inside in any direction, and so can a rest between two demolished sections. One at the end of its wall may be inside of the
            // other wall when they meet in a corner, but not in line with it.
            const isInside = [a, b].every(({along, beside}) => along > -0.01 && along < length + 0.01 && Math.abs(beside) < base.depth / 2 + 0.01) && Math.abs(a.beside + b.beside) < base.depth - 0.02;
            const owner = one.id === wall.id ? wall : other, hasEnd = ['p1', 'p2'].some(end => LIB.distance(one[end], owner[end]) < 0.01);
            if (isInside && (one === owner || !hasEnd)) return LIB.distance(one.p1, one.p2);
            const side = [Math.max(Math.min(a.along, b.along), 0), Math.min(Math.max(a.along, b.along), length)], slope = (b.beside - a.beside) / (b.along - a.along);
            if (!(side[1] - side[0] > 1e-6)) return 0;
            if (isInside && Math.abs(slope) < 0.1) return side[1] - side[0];
            // The stretch where the middle of the thinner wall is inside the thicker one. Walls that cross or meet at an angle share a little. The ends of two in one line must not: with half a
            // centimetre in common the core does not join them, and the rooms on both sides become one or are lost.
            const near = Math.abs(slope) < 1e-9 ? (Math.abs(a.beside) < depth / 2 ? side : [0, 0]) : [-1, 1].map(sign => a.along + (sign * depth / 2 - a.beside) / slope).sort((a, b) => a - b);
            const shared = Math.min(side[1], near[1]) - Math.max(side[0], near[0]), isWhole = shared > side[1] - side[0] - 1e-6;
            return shared > (Math.abs(slope) < 0.1 ? 0.401 : isWhole ? depth : 3 * depth) ? shared : 0;
        };
        return partsFor(wall, other).flatMap(one => partsFor(other, wall).map(two => Math.max(common(one, two), common(two, one)))).reduce((sum, length) => sum + length, 0);
    }

    // An edit must not put a wall onto another one. What lies there already may stay.
    function checkOverlaps(before, after, id) {
        for (const other of Object.values(after)) {
            if (other.id === id || other.child) continue;
            const common = overlapOf(after[id], other);
            const was = before[other.id] ? overlapOf(before[id], before[other.id]) : 0;
            if (common > (was && was + 1)) throw new Error(`Wall "${id}" would lie on wall "${other.id}" for ${round(common)} cm, and no device could be put there. Delete or move one of them first.`);
        }
    }

    // Where a point is for someone who goes along a wall.
    function seenFrom(wall, p) {
        const {u, length} = axesOf(wall), x = p.x - wall.p1.x, y = p.y - wall.p1.y;
        return {along: x * u.x + y * u.y, beside: x * u.y - y * u.x, length};
    }

    // The editor joins a T-junction at the face of the crossed wall. Move an end that lies inside it there.
    function stopAtFace(wall, crossed, nameOf, joints, isOlder) {
        for (const host of partsFor(crossed, wall)) {
            const seen = p => seenFrom(host, p), {length} = axesOf(host), edge = host.depth / 2;
            // Demolished sections give a wall of the original plan more ends.
            for (const part of partsFor(wall, crossed)) for (const [end, other] of [['p1', 'p2'], ['p2', 'p1']]) {
                const p = part[end], q = part[other], {along, beside} = seen(p), {along: reach, beside: far} = seen(q);
                if (Math.abs(beside) > edge - 0.01 || along < -0.01 || along > length + 0.01) continue; // LIB.distance rounds
                if (['p1', 'p2'].some(corner => LIB.arePointsEqual(p, host[corner], 2))) continue; // the core takes these ends for one corner
                // checkOverlaps looks at a wall that is inside as a whole, and at two walls in one line.
                const isAcross = Math.abs(far) > edge;
                if (!isAcross && (reach > -0.01 && reach < length + 0.01 || Math.abs(far - beside) < 0.1 * Math.abs(reach - along))) continue;
                const share = (Math.sign(far) * edge - beside) / (far - beside), cut = share * LIB.distance(p, q), landing = along + share * (reach - along);
                if (!isAcross || cut > 2 * host.depth || landing < -0.01 || landing > length + 0.01) throw new Error(`The end of ${nameOf(wall)} is inside ${nameOf(crossed)}, and they meet at too sharp an angle or too near its end to be joined. ${isOlder ? 'Move the new wall away from this end.' : 'End it at the face of that wall.'}`);
                // Which of the two to cut would depend on their order, and one of the results is no joint.
                const near = ['p1', 'p2'].find(corner => { const seen = seenFrom(part, host[corner]); return Math.abs(seen.beside) < part.depth / 2 - 0.01 && seen.along >= -0.01 && seen.along <= seen.length + 0.01; });
                if (near) throw new Error(`The ends of ${nameOf(wall)} and ${nameOf(crossed)} are ${round(LIB.distance(p, host[near]))} cm apart, and the editor joins them in a corner only when they are the same point. Give the new wall the end point of the other one.`);
                // The original plan does not change for a partition that comes later, and with an end inside of it the core does not divide the room.
                if (wall.plan === 'a' && crossed.plan !== 'a') {
                    const inside = round(Math.abs(Math.sign(far) * edge - beside)), isEnd = LIB.distance(p, wall[end]) < 0.01;
                    throw new Error(isOlder ? `${isEnd ? 'The end' : 'What stays'} of ${nameOf(wall)} would ${isEnd ? 'be' : 'end'} ${inside} cm inside ${nameOf(crossed)}. A wall of the original plan does not get shorter for a new partition: move the partition by ${inside} cm or make it thinner, so that its face is at this end.`
                        : `The end of ${nameOf(wall)} is ${inside} cm inside ${nameOf(crossed)}, which is not in the original plan. End it at the face of that partition.`);
                }
                wall[end] = {x: p.x + share * (q.x - p.x), y: p.y + share * (q.y - p.y)};
                const joint = `${wall.id} ${end}`;
                if (joints.has(joint)) throw new Error(isOlder ? `Two of the new walls would cut the same end of ${nameOf(wall)}. Add them one after another.` : `Two walls would cut the same end of ${nameOf(wall)}, and it could be joined to one of them only. End it at the face of that one.`);
                joints.set(joint, {wall, end, crossed});
                if (LIB.distance(wall.p1, wall.p2) <= 3) throw new Error(`Nothing would be left of ${nameOf(wall)}: it is hardly longer than ${nameOf(crossed)} is thick.`);
                // Openings and demolished sections are measured from the first end, and they stay where they are.
                for (const own of [...Object.values(wall.holes || {}), ...Object.values(wall.sectors || {})]) {
                    if (end === 'p1') own.p1d -= cut;
                    placeHole(wall, own);
                }
            }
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
    const directionOf = type => Object.entries(OPENINGS).find(([name, [native]]) => native === type || name === type)?.[1][1];
    // Sliding systems set their own place across the wall.
    const CENTRED = /^(doorway|door_penal|door_system)/;

    function newHole(name, wall, {distance, width, height, floor_height, opening, depth}) {
        const [type, direction = 'n'] = OPENINGS[name];
        const size = defs[type] || defs[name] || defs.door, thickness = depth ?? Math.min(name.startsWith('door') ? defs.door.depth : size.depth, wall.depth);
        if (opening && direction === 'n') throw new Error(`"${name}" has no leaf that opens. Leave out "opening".`);
        if (opening && opening.includes('-') !== direction.includes('-')) throw new Error(`"${name}" opens one of: ${direction.includes('-') ? 'l-l, l-r, r-l, r-r' : 'l, r'}.`);
        if (depth !== undefined && type === 'ventHole') throw new Error('A ventilation hole goes through the whole wall. Leave out "depth".');
        const hole = {id: LIB.id(), plan, type, p1d: distance};
        if (type === 'ventHole') return {...hole, width: width || size.width, height: height || size.height};
        hole.opening = opening || direction;
        if (type === 'windoor') {
            const door = size.door_width;
            const total = width || size.window_width + door;
            if (total < door + size.window.width_min) throw new Error(`A balcony block has to be at least ${door + size.window.width_min} cm wide.`);
            return {...hole, group: 'windows', width: total, window_width: total - door, window_height: size.window_height, door_width: door,
                door_height: height || size.door_height, floor_height: floor_height ?? size.floor_height, door_position: hole.opening.at(-1), depth: thickness, slopes: size.slopes};
        }
        if (/window/.test(type)) return {...hole, group: 'windows', width: width || size.width, height: height || size.height, depth: thickness,
            floor_height: floor_height ?? size.floor_height, slopes: size.slopes};
        return {...hole, group: 'doors', width: width || size.width || defs.door.width, height: height || (type === 'door_garage' && size.height) || defs.door.height, depth: thickness,
            ...(!CENTRED.test(type) && {position: 'r', offset: (wall.depth - thickness) / 2})};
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
            depth: number('Thickness of the frame or of one leaf, not more than the wall. Defaults to the type, or to a thinner wall.', {minimum: 1, maximum: 100}),
            opening: {enum: ['l', 'r', 'l-l', 'l-r', 'r-l', 'r-r'], description: 'Which way it opens. Single doors take two letters, double doors one.'}
        },
        required: ['wall', 'type', 'distance'],
        sheet: ({wall}) => record('walls', wall).plan === 'c' ? 'create_walls' : 'init',
        run({wall: wallId, type, ...options}, bridge, notices) {
            const wall = record('walls', wallId);
            const hole = newHole(type, wall, options), document = bridge.copy();
            const overlap = Object.values(wall.holes || {}).find(other => Math.abs(other.p1d - hole.p1d) < (other.width + hole.width) / 2);
            if (overlap) throw new Error(`The opening overlaps "${overlap.id}".`);
            placeHole(wall, hole);
            mountingHeights.fitOpenings({holes: [hole]});
            fitOpening(wall, hole, ['width', 'height', 'window_width', 'window_height', 'door_height', 'floor_height', 'depth']);
            warnOfLayers(wall, hole, notices);
            const usual = defs[hole.type]?.depth;
            if (options.depth === undefined && hole.depth < usual) notices.push(`Opening "${hole.id}" is ${round(hole.depth)} cm thick, like its wall. The usual thickness of "${type}" is ${usual} cm.`);
            (document.walls[wallId].holes ||= {})[hole.id] = hole;
            bridge.restore(document);
            if (!WALLS[wallId].holes[hole.id]) throw new Error('The editor rejected this opening.');
            return {id: hole.id};
        }
    });

    define('add_pillar', {
        kind: 'edit',
        sheet: ({type}) => type === 'gypsum_box' ? 'create_walls' : 'init',
        description: 'Add a load-bearing column, or a plasterboard box that hides pipes. At a wall, its side has to lie on the face of the wall, not inside it.',
        input: {
            type: {enum: ['pillar', 'gypsum_box'], description: 'Default pillar.'}, point: point('Centre'),
            width: number('Default 20, box 70', {minimum: 10, maximum: 2000}), height: number('Depth on the plan. Default 20', {minimum: 10, maximum: 600}), angle: number('Degrees')
        },
        required: ['point'],
        run({type = 'pillar', point: pc, width = defs[type].width, height = defs[type].height, angle = 0}, bridge, notices) {
            const id = LIB.id();
            bridge.drawWithRooms();
            const rooms = Object.keys(ROOMS2), lostDevices = watchDevices(bridge);
            PILLARS[id] = new Pillar({id, role: type === 'pillar' ? 'pillar' : 'gypsum', pc, width, height, angle});
            bridge.drawWithRooms();
            // The core finds no outline of a room whose wall is cut by a pillar, and forgets the room.
            if (rooms.some(id => !ROOMS2[id])) throw new Error('It would cut into a wall, and the editor would lose the room with its name and finishes. Move it until its side lies on the face of the wall, which is half of the wall\'s "depth" away from its p1–p2 line.');
            const covered = lostDevices();
            if (covered.length) notices.push(`It covers these devices or a part of them: ${covered.join(', ')}. Move them with update_objects.`);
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
                if (name === 'socket_group' && !props?.socket_group) throw new Error('A frame is made of its devices: pass the first one as "name", e.g. "socket", and the others as "posts".');
                if (name !== 'socket_group' && !(posts.length && socketsGroup.is_allow(name))) {
                    // A copy goes to a sheet of its original. Devices of the original plan lose this mark on any other sheet than their own.
                    const all = sheetsOf(global_tools[name]), own = keysOf(props?.plan), isOwn = sheet => own.a ? sheetKey(sheet) === 'a' : own[sheetKey(sheet)];
                    return all.some(isOwn) ? all.filter(isOwn) : all;
                }
                const first = name === 'socket_group' ? props.socket_group : [{name}];
                checkPosts(first);
                checkPosts([...first, ...posts.map(name => ({name}))]);
                return Object.keys(socketsGroup.get_plans([...first, ...posts.map(name => ({name}))]));
            });
            const fits = id => options.every(sheets => sheets.includes(id));
            const places = () => 'They belong to: ' + [...new Set(items.map(({name}, i) => `${name} – ${options[i].join(', ')}`))].join('; ') + '.';
            if (sheet) {
                if (!fits(sheet)) throw new Error(`These objects are not available on "${sheet}". ${places()}`);
                return sheet;
            }
            // Without a word, nothing new becomes a part of the original plan.
            const originals = items.filter(({props}) => keysOf(props?.plan).a);
            if (originals.length && originals.length < items.length) throw new Error(`Only a part of these objects belongs to the original plan. Add them in separate calls, or pass "sheet": "${sheetName('a')}" for all of them.`);
            if (fits(bridge.activeSheet())) return bridge.activeSheet();
            const common = options[0].find(fits);
            if (!common) throw new Error(`These objects have no sheet in common. Add them in separate calls. ${places()}`);
            return common;
        },
        run({items}, bridge) {
            const ids = items.map(({posts, ...entry}) => createItem(entry, posts)), copies = ids.filter((id, i) => items[i].props?.plan);
            if (copies.length) {
                const document = bridge.copy();
                bridge.restore(document);
                for (const id of copies) checkSheets(document.items[id].name, document.items[id], ITEMS[id].props);
            }
            checkHeights(ids);
            // Under another ceiling a copy hangs at another height. A height that somebody has asked for stays.
            for (const [i, {props}] of items.entries()) if (props?.over_floor && !('id' in props || 'item_id' in props)) checkMount(ids[i], props.over_floor);
            return {ids};
        }
    });

    define('connect', {
        kind: 'edit',
        description: 'Draw a cable, pipe, duct or light strip through a path. A path entry is an existing object ({id}), or a free point ({x, y}) where the line bends. Use type "cable" to assign a lamp to a switch: path = [switch post, lamp]. A power cable from a board to a socket: type "wire_3_25", path = [board, bends…, socket post]. To change a cable or pipe that is drawn already, use edit_line.',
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
            refuseLoops(lineTools().find(tool => tool.name === type).lining, () => drawLine(type, path, notices));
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
        keepsElevations: true,
        // The core knows the rooms before the renovation only on the sheet of the original plan. A device that hangs on their walls needs them.
        sheet({collection, changes}, bridge) {
            const isOriginal = ({id, set}) => {
                const props = collection === 'items' && ITEMS[id]?.props, sheets = keysOf(set.plan);
                if (!props || global_tools[props.name]?.anchor !== 'wall' || !('a' in sheets ? sheets.a : props.plan?.a)) return false;
                return !props.plan?.a || ['pc', 'width', 'height', 'width_k', 'height_k', 'socket_group'].some(key => key in set && !same(key === 'pc' ? {...props.pc, ...set.pc} : set[key], props[key]));
            };
            const isBuilding = ({id}) => ['walls', 'pillars', 'rigels'].includes(collection) && storages()[collection][id]?.plan !== 'c' && Object.values(ITEMS).some(({props}) => global_tools[props?.name]?.anchor === 'wall' && props.plan?.a);
            return changes.some(change => isOriginal(change) || isBuilding(change)) ? sheetName('a') : bridge.activeSheet();
        },
        description: 'Change fields of existing objects with a JSON merge patch: given fields replace. For heights, places on a wall, models and colours of electrical devices use set_devices, for routes of cables and pipes edit_line. Read the records with get_objects first. Size, place, height, sheets, options and the devices of a frame can be changed; rooms, joints of cables and the type of an object cannot. Openings are in walls: {"holes": {"<id>": {"width": 90, "p1d": 120}}}. Move an item by its "pc"; one that hangs on a wall snaps to the wall nearest to that point, at most 60 cm away, and slides along its own wall when the point is as far from it as now. Mounting height: {"over_floor": {"value": 90}}, in centimetres from the finished floor; "height" of an item is its depth on the plan.',
        input: {
            collection,
            changes: list(object({id: text('Object ID'), set: {type: 'object', description: 'Only the fields to change. Values as they are now do no harm.'}}, ['id', 'set']), 'Changes, applied together')
        },
        required: ['collection', 'changes'],
        run({collection, changes}, bridge, notices) {
            const document = bridge.copy(), edits = [], types = [], places = Object.fromEntries(Object.values(document.items).map(({id, pc}) => [id, pc]));
            for (const {id, set} of changes) {
                record(collection, id);
                if ('id' in set && set.id !== id) throw new Error('IDs cannot be changed.');
                if (edits.some(edit => edit.id === id)) throw new Error(`"${id}" is listed twice. Put all its fields into one change.`);
                const before = document[collection][id], ignored = [], own = {items: SETTINGS, walls: {holes: 1}}[collection] || {};
                const changed = changesOf(collection, before, Object.fromEntries(Object.entries(set).filter(([key]) => !(key in own))), ignored);
                if (ignored.length) notices.push(`Left as it was, because the editor works it out itself: ${ignored.map(key => `"${key}"`).join(', ')} of "${id}".`);
                if (changed.vertexes) changed.vertexes = moveBends(changed.vertexes, before);
                for (const [key, value] of Object.entries(changed)) if (value !== undefined) checkValue(key, value);
                for (const [key, [least, most]] of Object.entries(bodyOf(collection, before))) {
                    if (key in changed && !(changed[key] >= least && changed[key] <= most)) throw new Error(`"${key}" of "${id}" would be ${changed[key]} cm. The editor allows ${least} to ${most} cm.`);
                }
                // What a frame can be asked for follows from its new devices.
                if (collection === 'items') for (const key of Object.keys(own).filter(key => key in set)) {
                    const now = own[key](set[key], changed.socket_group && key !== 'plan' ? {...before, socket_group: changed.socket_group} : before);
                    if (!same(now, before[key])) changed[key] = now;
                }
                const value = document[collection][id] = {...before, ...changed};
                for (const key of Object.keys(changed)) if (changed[key] === undefined) delete value[key];
                if (collection === 'items' && Object.keys(changed).length) finishItem(value, before, changed);
                if (collection === 'walls') finishWall(value, before, changed, 'holes' in set ? set.holes : {}, notices);
                if (changed.type) {
                    types.push([id, changed.type]);
                    value.type = before.type;
                }
                edits.push({id, before, changed, value});
            }
            if (edits.every(({changed, value, before}) => !Object.keys(changed).length && same(value, before))) return;
            const raised = collection === 'items' ? edits.filter(({changed}) => changed.over_floor).map(({id}) => id) : [], excess = excessOf(raised), hung = depthsOf(raised);
            const isBuilding = ['walls', 'pillars', 'rigels'].includes(collection), checkMarks = collection === 'walls' && watchWalls(bridge);
            if (isBuilding && !checkMarks) bridge.drawWithRooms();
            const lostDevices = isBuilding && watchDevices(bridge);
            if (collection === 'walls') rebuildWalls(document, edits, bridge);
            else bridge.restore(document);
            if (isBuilding && collection !== 'walls') bridge.drawWithRooms();
            for (const [id, type] of types) retype(id, type);
            if (types.length) bridge.restore(bridge.copy());
            const now = bridge.copy();
            checkNothingLost(document, now);
            for (const {id, before, changed, value} of edits) {
                if (collection === 'walls') {
                    checkPairs(before, now.walls[id]);
                    checkOverlaps({...document.walls, ...Object.fromEntries(edits.map(edit => [edit.id, edit.before]))}, now.walls, id);
                }
                const kept = Object.fromEntries(Object.keys(changed).map(key => [key, value[key]]));
                checkKept(collection, id, changed.type ? {...kept, type: changed.type} : kept, before, now[collection][id]);
                // A sheet that goes together with another one.
                if (collection === 'items' && changed.plan) checkSheets(id, value, now.items[id]);
                if (collection === 'walls') for (const hole of Object.values(value.holes || {})) checkKept('walls', hole.id, Object.fromEntries(OPENING_FIELDS.map(key => [key, hole[key]])), before.holes[hole.id], now.walls[id].holes[hole.id]);
            }
            if (isBuilding) {
                checkRoomsKept(document.rooms2, now.rooms2);
                if (checkMarks) checkMarks();
                const [lost] = lostDevices();
                if (lost) throw new Error(`"${lost}" (${toolTitle(ITEMS[lost].props.name)}) would not be on a wall of a room any more, or another wall would stand in its place or go through it. Move or delete the device first.`);
            }
            moveComments(places, !isBuilding);
            checkHeights(raised, excess, hung);
            for (const {id, set} of changes) {
                const before = edits.find(edit => edit.id === id).before;
                if (raised.includes(id) && Number(set.over_floor.value) !== Number(before.over_floor.value)) checkMount(id, set.over_floor);
            }
        }
    });

    // Some sheets go together: whenever the editor reads the plan, it puts the object on the other one too.
    function checkSheets(what, {name, plan: sheets}, {plan: kept}) {
        const returned = Object.keys(kept).find(sheet => !(sheet in sheets));
        if (returned) throw new Error(`"${what}" (${toolTitle(name)}) cannot be left off "${sheetName(returned)}" while it is on ${Object.keys(sheets).map(sheet => `"${sheetName(sheet)}"`).join(', ')}: the editor puts it back there.`);
    }

    function finishItem(value, before, changed) {
        if (changed.socket_group) {
            const posts = changed.socket_group;
            value.plan = Object.fromEntries(Object.keys(socketsGroup.get_plans(posts)).map(sheet => [sheet, before.plan[sheet] ?? 1]));
            Object.assign(value, {width: 7 * (posts.length + 1), height: socketsGroup.get_max_height(posts)}); // as the core works it out
        }
        if (before.name === 'socket_group' && (changed.width || changed.height)) throw new Error('The size of a frame follows from its devices.');
        if (changed.scale_x) value.scale_y ??= 1; // the core mirrors an object only when it has both
        // Furniture whose saved centre is not where it stands is "repaired" by the core: it slides off by the difference.
        delete value.center3d;
        if (global_tools[value.name]?.anchor === 'wall') keepAtWall(value, before);
    }

    function finishWall(value, before, changed, openings, notices) {
        if (changed.material && !(before.plan === 'c' && Object.values(PARTITIONS).includes(changed.material))) throw new Error(`"material" belongs to a new partition and is one of: ${Object.values(PARTITIONS).join(', ')}.`);
        if (formOf(openings) !== 'an object') throw openings === null ? cannotRemove('holes', before.holes) : new Error('"holes" is an object: {"<opening ID>": {"width": 90}}.');
        value.holes = {...before.holes};
        const edited = changeOpenings(value, before, openings);
        // Like the editor: what would stick out of its wall goes to the middle of it.
        for (const hole of Object.values(value.holes)) {
            if (changed.depth < before.depth && hole.depth > changed.depth) {
                throw new Error(`Opening "${hole.id}" is ${round(hole.depth)} cm thick and would stick out of a ${round(changed.depth)} cm wall. Change both at once: {"depth": ${changed.depth}, "holes": {"${hole.id}": {"depth": ${changed.depth}}}}.`);
            }
            if (changed.depth || edited[hole.id]?.includes('depth')) warnOfLayers(value, hole, notices);
            const isAsked = ['position', 'offset'].some(key => edited[hole.id]?.includes(key));
            if (isAsked || !changed.depth && !edited[hole.id]?.includes('depth') || !(Math.abs(hole.offset) > playOf(value, hole) + 0.01)) continue;
            value.holes[hole.id] = {...hole, position: 'c', offset: 0};
            notices.push(`Opening "${hole.id}" stands in the middle of its wall now: its place at the side would stick out.`);
        }
        // The points keep notes about the walls they were joined to. The core finds the new neighbours itself.
        for (const end of ['p1', 'p2']) if (changed[end]) value[end] = {x: value[end].x, y: value[end].y};
        if (LIB.distance(value.p1, value.p2) <= 3) throw new Error('A wall must be longer than 3 cm.');
        for (const hole of Object.values(value.holes)) {
            if (!edited[hole.id] && !changed.p1 && !changed.p2) continue;
            value.holes[hole.id] = {...hole};
            placeHole(value, value.holes[hole.id]);
        }
        if (!before.holes) delete value.holes;
    }

    // The core deletes records that it cannot read, and says so only to its log.
    function checkNothingLost(before, now) {
        const openings = ({walls}) => Object.fromEntries(Object.values(walls).flatMap(({holes}) => Object.entries(holes || {})));
        const sections = ({walls}) => Object.fromEntries(Object.values(walls).flatMap(({sectors}) => Object.entries(sectors || {})));
        const lost = [...collections.filter(name => name !== 'rooms2').map(name => [name, before[name], now[name]]), ['openings', openings(before), openings(now)], ['demolished sections', sections(before), sections(now)]]
            .flatMap(([name, was, is]) => Object.keys(was || {}).filter(id => !is?.[id]).map(id => `${name}/${id}`));
        if (lost.length) throw new Error(`The editor rejected the new values: it would delete ${lost.slice(0, 5).join(', ')}.`);
    }

    const DIRECTIONS = {floor: '1', ceiling: '2'};

    define('set_devices', {
        kind: 'edit',
        description: 'Change electrical devices that are on the plan already: mounting height, place along the wall, model, colour and shutters of sockets and switches, wiring of a board along the floor or the ceiling. One entry may name several devices. A frame is one device: use its ID without "|s|". Cables stay connected. Check the result with get_wall_elevations.',
        input: {
            changes: list(object({
                ids: list(text('Object ID'), 'Devices that get these settings'),
                height: number('Centimetres from the finished floor to the middle of a socket, switch or box, or to the lower edge of a board or lamp.', {minimum: 0, maximum: 999}),
                below_ceiling: number('Instead of "height": centimetres from the ceiling down to the same place of the device. It then follows the ceiling when the height of the room changes.', {minimum: 0, maximum: 999}),
                from_left: number('Move along the same wall: centimetres from the left corner of the wall to the middle of the device, seen from inside the room, as in get_wall_elevations. For one device.', {minimum: 0}),
                model: {enum: ['main', 'technical', 'premium'], description: 'Series of sockets and switches. The user may have given them names of their own.'},
                color: {enum: ['default', 'white_glossy', 'white_matte', 'cashmere', 'silk', 'steel', 'titanium', 'graphite', 'black_matte', 'denim', 'cotton', 'cappuccino', 'gray'], description: 'default = the colour the user has chosen for the model.'},
                shutters: {type: 'boolean', description: 'Sockets with protective shutters'},
                wiring: {enum: Object.keys(DIRECTIONS), description: 'Only for a board: whether the cables run along the floor or the ceiling. Changes their lengths. One board keeps this setting for the whole plan, and the reply for another one names it. It counts where neither the line nor its board has a "direction", see set_board and set_board_lines.'}
            }, ['ids']), 'Changes, applied together', {maxItems: 50})
        },
        required: ['changes'],
        run({changes}, bridge) {
            const document = bridge.copy(), raised = [], given = new Set(), places = Object.fromEntries(Object.values(document.items).map(({id, pc}) => [id, pc]));
            for (const {ids, ...settings} of changes) {
                if (!Object.keys(settings).length) throw new Error(`Nothing to change for ${ids.join(', ')}. Pass "height", "from_left", "color" or another setting.`);
                if ('height' in settings && 'below_ceiling' in settings) throw new Error('Pass either "height" or "below_ceiling".');
                if ('from_left' in settings && ids.length > 1) throw new Error('"from_left" is the place of one device. Use an entry for each.');
                for (const id of ids) {
                    if (id.includes('|s|')) throw new Error(`"${id}" is a post. These settings belong to the whole frame: use "${id.split('|s|')[0]}".`);
                    for (const name of Object.keys(settings).map(name => name === 'below_ceiling' ? 'height' : name)) {
                        if (given.has(name + ' ' + id)) throw new Error(`"${id}" gets "${name}" twice. Give it each setting once.`);
                        given.add(name + ' ' + id);
                    }
                    setDevice(record('items', id), document.items[id], settings);
                    if ('height' in settings || 'below_ceiling' in settings) raised.push(id);
                }
            }
            const excess = excessOf(raised);
            bridge.restore(document);
            checkHeights(raised, excess);
            moveComments(places, true);
            window.refreshEquipment?.();
        }
    });

    function setDevice(item, props, {height, below_ceiling, from_left, model, color, shutters, wiring}) {
        const what = `"${props.id}" (${toolTitle(props.name)})`, setOption = (field, options, value) => {
            const {title} = options.find(option => option.value === value);
            props[field] = {value, title};
        };
        if (height !== undefined || below_ceiling !== undefined) {
            if (!props.over_floor) throw new Error(`${what} has no mounting height.`);
            props.over_floor = {...props.over_floor};
            delete props.over_floor.from_ceiling;
            if (height !== undefined) {
                const sill = mountingHeights.heightOf(item) - (parseFloat(item.props.over_floor.value) || 0); // on the reveal of a window the core counts from there
                if (height < sill) throw new Error(`${what} is on the reveal of a window, and its sill is ${round(sill)} cm above the floor.`);
                props.over_floor.value = round(height - sill);
            } else {
                if (!mountingHeights.isShown(item)) throw new Error(`${what} does not hang on a wall, so its height is not counted from the ceiling. Use "height".`);
                if (below_ceiling > mountingHeights.clearHeight(item)) throw new Error(`${what} would be under the floor: the ceiling is ${mountingHeights.clearHeight(item)} cm above it.`);
                props.over_floor.from_ceiling = {distance: below_ceiling};
            }
        }
        if (model !== undefined || color !== undefined || shutters !== undefined) {
            if (!fixture_options.ensureItem(props)) throw new Error(`${what} has no model or colour. Only sockets and switches have them.`);
            if (shutters !== undefined && !fixture_options.isSocketItem(props)) throw new Error(`${what} has no shutters. Only sockets have them.`);
            if (model) setOption('fixture_class', fixture_options.getClassOptions(), model);
            if (color) setOption('fixture_color', fixture_options.colorOptions, color);
            if (shutters !== undefined) setOption('fixture_shutters', fixture_options.shutters, shutters ? 'with_shutters' : 'without_shutters');
        }
        if (wiring) {
            const direction = global_tools[props.name].custom_options?.electric_direction;
            if (!direction) throw new Error(`${what} is not a board. The cables of other devices are laid as the sheet of wiring says.`);
            // The core lays the cables of the whole plan as one board says: the first one with a cable for sockets, or the first one.
            const main = cableGeometry.decidingShield()?.props.id;
            if (main && main !== props.id) throw new Error(`${what} does not decide about the wiring: all cables of the plan run as board "${main}" says. Set it there, and it counts for every board, or give this one a "direction" of its own with set_board.`);
            setOption('electric_direction', Object.values(direction.options), DIRECTIONS[wiring]);
        }
        if (from_left !== undefined) slide(item, props, from_left, what);
    }

    // Along the same wall, so near a corner the device does not jump to the next one.
    function slide(item, props, from_left, what) {
        const walls = ROOMS2[props.id_room] ? wallElevations.survey(ROOMS2[props.id_room]) : [];
        const wall = walls.find(({devices}) => devices.some(device => device.item === item));
        if (!wall) throw new Error(`${what} is not on the elevations of a room, so it has no left corner. Use update_objects with "pc" to move it.`);
        const {length, line} = wall, half = Math.min(props.width / 2, length / 2);
        if (from_left < half - 0.01 || from_left > length - half + 0.01) throw new Error(`${what} is ${round(props.width)} cm wide and its wall ${round(length)} cm long: "from_left" may be from ${round(half)} to ${round(length - half)}.`);
        const step = from_left - wall.devices.find(device => device.item === item).at;
        if (props.plan?.a) throw new Error(`${what} belongs to the original plan, where the walls can be others. Use update_objects with "pc" to move it.`);
        props.pc = {...props.pc, x: props.pc.x + (line.p2.x - line.p1.x) * step / length, y: props.pc.y + (line.p2.y - line.p1.y) * step / length};
        keepAtWall(props, item.props); // another wall can stand in its way
        delete props.center3d; // as in update_objects
    }

    // Light groups join switches and lamps without a route, light strips and warm floors are shapes of their own.
    const ROUTES = ['cables_socket', 'cables_conditioner', 'cables_warm_floor', 'pipes', 'pipes_conditioner', 'pipes_heat', 'pipes_ventilation', 'pipes_warm_floor'];

    define('edit_line', {
        kind: 'edit',
        destructive: true,
        description: 'Change the route of an existing cable or pipe instead of drawing it again. list_objects gives its "points" and "segments". '
            + '"reconnect" lets go of the second point of "segment" and leads that segment to "to", an object or a free point; the rest of the line stays. "remove_segment" takes one segment out: the line falls into two, and both stay in their line of the board. '
            + '"add_bend" puts a free point "to" into "segment", "move_bend" moves the free point "bend" to "to", "remove_bend" straightens the line there. A part of a divided line gets a new ID: the reply has the lines as they are now.',
        input: {
            collection: {enum: ROUTES}, id: text('ID of the line'),
            action: {enum: ['reconnect', 'remove_segment', 'add_bend', 'move_bend', 'remove_bend']},
            segment: list(text('ID of a point of the line'), 'Two neighbouring points, as in "segments". For "reconnect" the first one stays and the second one is let go.', {minItems: 2, maxItems: 2}),
            bend: text('ID of a point of type "node"'),
            to: {anyOf: [object({id: text('Object ID. For sockets and switches the post ID ("item|s|post").')}, ['id']), point('Free point')], description: 'New end or place'}
        },
        required: ['collection', 'id', 'action'],
        sheet({collection, id}, bridge) {
            const {plan: sheet} = record(collection, id).getLining();
            return sheet ? rename_plan(sheet) || sheet : bridge.activeSheet();
        },
        run({collection, id, action, segment, bend, to}, bridge, notices) {
            const line = record(collection, id), lining = line.getLining(), shown = one => JSON.stringify(describe(collection, one)), before = new Map(Object.values(storages()[collection]).map(one => [one.id, shown(one)]));
            const needs = {reconnect: ['segment', 'to'], remove_segment: ['segment'], add_bend: ['segment', 'to'], move_bend: ['bend', 'to'], remove_bend: ['bend']}[action];
            const given = {segment, bend, to}, missing = needs.filter(name => !given[name]), extra = Object.keys(given).filter(name => given[name] && !needs.includes(name));
            if (missing.length || extra.length) throw new Error(`"${action}" takes ${needs.map(name => `"${name}"`).join(' and ')}${extra.length ? `, not "${extra[0]}"` : ''}.`);
            const segments = segmentsOf(line).map(pair => pair.map(index => line.vertexes[index].id));
            if (segment && !segments.some(pair => pair.includes(segment[0]) && pair.includes(segment[1]) && segment[0] !== segment[1])) {
                throw new Error(`"${id}" has no segment ${JSON.stringify(segment)}. Its segments: ${JSON.stringify(segments.slice(0, 40))}.`);
            }
            if (bend && line.items[bend] !== 'node') {
                const bends = line.vertexes.filter(({type}) => type === 'node').map(vertex => vertex.id);
                throw new Error(`"${bend}" is not a bend of this line. ${bends.length ? 'Its bends: ' + bends.join(', ') : 'It has none'}.`);
            }
            if (action !== 'reconnect' && to && !('x' in to)) throw new Error(`"${action}" takes a free point as "to": {"x": number, "y": number}.`);
            if (action === 'remove_segment') line.deleteByLine(segment.join(':'));
            else if (action === 'add_bend') checkApart(to, beside(line, addBend(line, segment, to)));
            else if (action === 'move_bend') {
                checkApart(to, beside(line, bend));
                moveBend(line, bend, to);
            } else if (action === 'remove_bend') {
                const count = segments.filter(pair => pair.includes(bend)).length;
                if (count !== 2) throw new Error(count === 1 ? `"${bend}" is a loose end. Use "remove_segment" to shorten the line or "reconnect" to join it.` : `${count} segments meet at "${bend}", so it cannot be straightened.`);
                const [one, other] = ends(line, bend);
                if ([one, other].some(({type}) => type === 'node')) checkApart(one.point, [other.point]); // two devices can hang above each other
                line.unionLine(bend);
                line.draw();
            } else reconnect(line, segment, to, notices);
            const now = Object.values(storages()[collection]).filter(one => one.id === id || shown(one) !== before.get(one.id));
            return {lines: now.map(one => describe(collection, one)), ...(!now.length && {lines_note: 'It was the only segment, so the line is gone.'})};
        }
    });

    const APART = 10; // centimetres between points of a line, as in the core
    function checkApart(p, points) {
        if (points.some(other => LIB.distance(p, other) < APART)) throw new Error(`Points of a line must be at least ${APART} cm apart.`);
    }

    // The points beside this one, and where they are.
    const ends = (line, id) => segmentsOf(line).map(pair => pair.map(index => line.vertexes[index])).filter(pair => pair.some(vertex => vertex.id === id)).map(([from, to]) => from.id === id ? to : from);
    const beside = (line, id) => ends(line, id).map(({point}) => point);

    function moveBend(line, id, to) {
        const node = line.getItem(id);
        node.setPoint(to);
        node.searchRoomId();
        line.draw();
    }

    // The core divides a segment at the cursor.
    function addBend(line, [from, to], point) {
        const ends = [from, to].map(id => line.vertexes.find(vertex => vertex.id === id).point), before = new Set(Object.keys(line.items));
        mouse.end = LIB.center(...ends);
        line.splitLine(from + ':' + to, mouse.end);
        const id = Object.keys(line.items).find(key => !before.has(key));
        if (!id) throw new Error('The editor did not divide this segment.');
        moveBend(line, id, point);
        return id;
    }

    const joined = (line, from, to) => segmentsOf(line).some(pair => pair.some(index => line.vertexes[index].id === from) && pair.some(index => line.vertexes[index].id === to));

    // The mouse moves only free ends. So a new bend divides the segment, the piece behind it goes, and what is left is a free end at
    // the new place. It is dropped on the object there as by the mouse, and the core joins the two lines when the object has one.
    function reconnect(line, [stays, leaves], to, notices) {
        const lining = line.getLining(), lines = () => Object.values(lining.get_trees_from_storage());
        const end = resolveEnd(lining, to), place = end.id;
        if (place === stays || place === leaves) throw new Error(`The segment ends at "${place}" already.`);
        if (place && joined(line, stays, place)) throw new Error(`"${stays}" and "${place}" are joined already. Use "remove_segment" to take the other segment out.`);
        checkVisible(line.type, end);
        const from = line.vertexes.find(({id}) => id === stays).point;
        const goal = end.point || (takesOutline(lining, end) ? outlineAnchor(lining, end, from).point : lining.get_point(line.type, end.target, place));
        checkApart(goal, [from]);
        // A loose end only moves, and at its own place nothing changes at all.
        if (end.point && line.items[leaves] === 'node' && beside(line, leaves).length === 1) {
            moveBend(line, leaves, goal);
            return;
        }
        const free = addBend(line, [stays, leaves], goal);
        line.deleteByLine(free + ':' + leaves);
        if (end.point) return;
        const rest = lines().find(one => joined(one, stays, free)), node = rest.getItem(free);
        lining.set_source_node(node);
        lining.target_connect = takesOutline(lining, end) ? outlineAnchor(lining, end, from).anchor : null;
        refuseLoops(lining, () => lining.union_node(end.target, place, end.node || null)); // counted after the cut: another loop may not take the place of one that it has opened
        lining.unselect_source_item();
        if (!lines().some(one => joined(one, stays, place)) || lines().some(({vertexes}) => vertexes.some(({id}) => id === free))) throw new Error(`Cannot lead this line to "${place}": ${notices.at(-1) || 'the editor does not join them. They may be connected already'}.`);
    }

    // Stored end points of an opening have to agree with its distance and width.
    function placeHole(wall, hole) {
        const length = LIB.distance(wall.p1, wall.p2);
        if (hole.p1d - hole.width / 2 < 0 || hole.p1d + hole.width / 2 > length) throw new Error(`Opening "${hole.id}" does not fit into its ${round(length)} cm wall.`);
        const at = distance => ({x: wall.p1.x + (wall.p2.x - wall.p1.x) * distance / length, y: wall.p1.y + (wall.p2.y - wall.p1.y) * distance / length});
        Object.assign(hole, {pc: at(hole.p1d), p1: at(hole.p1d - hole.width / 2), p2: at(hole.p1d + hole.width / 2)});
        for (const key of ['pcBak', 'p1d_']) delete hole[key]; // the place before the last dragging: the core would take the opening back to it
    }

    // Keeps the wall and the column of every device as they are given, whatever the core writes there meanwhile.
    function withOwners(owners, work) {
        const each = give => owners.forEach(({props, ...keys}) => Object.entries(keys).forEach(([key, id]) => Object.defineProperty(props, key, {...give(id), enumerable: true, configurable: true})));
        each(id => ({get: () => id, set() {}}));
        try {
            return work();
        } finally {
            each(id => ({value: id, writable: true}));
        }
    }

    define('delete_objects', {
        kind: 'edit',
        destructive: true,
        description: 'Delete objects. Lines attached to a deleted item, items mounted on a deleted wall and those on the reveal of a deleted opening go with it. The reply lists everything removed.',
        input: {
            collection: {enum: ['openings', 'room_dividers', 'ceiling_beams', ...collections.filter(name => name !== 'rooms2')], description: 'openings = doors and windows, room_dividers = lines of divide_room, ceiling_beams = ceiling_rigel of add_beam.'},
            ids: list(text('Object ID'), 'IDs to delete')
        },
        required: ['collection', 'ids'],
        run({collection, ids}, bridge, notices) {
            const before = bridge.copy().walls, filled = collection === 'openings' ? Object.values(before).filter(({holes}) => ids.some(id => holes?.[id]?.demount)) : [];
            // A deleted wall can have hidden that the core reads the marks of its neighbour in another way.
            const checkMarks = (filled.length || collection === 'walls') && watchWalls(bridge), isColumn = collection === 'pillars';
            if (isColumn) bridge.drawWithRooms();
            const drawn = drawnNow(bridge), held = isColumn || collection === 'walls' ? heldNow(bridge) : [];
            // The core deletes the devices of a wall or a column by its ID in them. That is the first one within half a centimetre, also a demolished one, and it looks for it
            // anew while it deletes. A device belongs to the nearest wall or column, and among equal ones to one that stays.
            const owners = isColumn || collection === 'walls' ? Object.values(ITEMS).map(({props}) => props).filter(props => global_tools[props?.name]?.anchor === 'wall' && !props.slope_side && isPoint(props.projection)).map(props => {
                const all = [...columnsOf(props, drawn).map(({id, gap}) => ({key: 'id_pillar', id, gap})), ...wallsOf(props, before, drawn).map(({wall, place}) => ({key: 'id_wall', id: wall.id, gap: place.gap}))];
                const least = Math.min(...all.map(({gap}) => gap)), near = all.filter(({gap}) => gap <= least + 0.01), owner = near.find(({id}) => !ids.includes(id)) || near[0];
                return {props, id_wall: undefined, id_pillar: undefined, ...owner && {[owner.key]: owner.id}};
            }) : [];
            withoutPointer(() => withOwners(owners, () => ids.forEach(id => remove(collection, id))));
            if (!checkMarks && !isColumn) return;
            for (const {id} of filled) checkOverlaps(before, bridge.copy().walls, id);
            if (checkMarks) checkMarks(); else bridge.drawWithRooms();
            const loose = looseSince(held, bridge);
            for (const [drawing, sheets] of [['a', 'on the original plan'], ['c', 'on the later sheets']]) {
                const some = loose.filter(one => one.drawing === drawing).map(({id}) => id);
                if (some.length) notices.push(`These devices stay, but ${sheets} no wall holds them any more: ${some.join(', ')}. Move, demolish or delete them.`);
            }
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
            const document = bridge.copy(), flag = undo ? 0 : 1, before = bridge.copy().walls;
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
                if (wall.holes[id].plan !== 'a' && !undo) throw new Error(`Opening "${id}" is new. Use delete_objects.`);
                wall.holes[id].demount = flag;
            }
            for (const id of items) {
                if (!['radiator_old', 'electric_shield_old'].includes(record('items', id).props.name)) throw new Error(`"${id}" cannot be demolished. Use delete_objects.`);
                document.items[id].demount = flag;
            }
            // Another wall may stand there by now.
            for (const {id, child} of Object.values(document.walls)) if (!child) checkOverlaps(before, document.walls, id);
            const checkMarks = watchWalls(bridge);
            bridge.restore(document);
            checkMarks();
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
            breaking: 'Breaking capacity, kA, as printed on the device (6000 = 6)',
            width: 'DIN modules. Breakers, RCDs, switches and SPDs take one per pole unless set. Others depend on the maker.'
        }[name]
    })]));

    function boardReport(board, survey) {
        const metres = cables => round(cables.reduce((sum, {length}) => sum + length, 0));
        const codes = boardModel.codes(board), supply = board.fed_by ? {} : board; // what a board behind another one remembers from before is of no use there
        return {
            id: board.id, name: board.name, item: board.item, ...(board.item && !ITEMS[board.item] && {item_note: 'This symbol is not on the plan any more.'}),
            fed_by: board.fed_by, places: board.places ?? null, per_row: board.per_row ?? null, pitch: board.pitch ?? null, label_height: board.label_height ?? null,
            direction: board.direction ?? null, tail: typeof board.tail === 'number' ? board.tail : null, tail_m: boardModel.tailOf(board) ?? cableGeometry.SPARE, suggested_tail_m: boardModel.suggestedTail(board),
            earthing: board.earthing ?? null, phases: supply.phases ?? null, inlet: supply.inlet ?? null, dwelling: supply.dwelling ?? null, loop: board.loop ?? null, loop_n: board.loop_n ?? null, allowed: supply.allowed ?? null, declared: supply.declared ?? null,
            protection: Object.fromEntries(Object.entries(boardModel.protectionOf(board)).map(([what, devices]) => [what, devices.length ? devices.map(({id}) => id) : boardModel.isRefused(board, what) ? 'no' : null])),
            undecided: boardModel.undecided(board), groups_from: boardModel.trunkOf(board).at(-1)?.id ?? null, modules: boardModel.modules(board),
            devices: boardModel.tree(board).map(({device, depth}) => ({...device, depth, code: codes.get(device.id), title: [boardModel.title(device), boardModel.ratings(device)].filter(Boolean).join(' ')})),
            lines: board.lines.map(line => {
                const {cables, length} = survey.lines.get(line.id);
                const backup = line.device ? boardModel.sourcesOf(board, line.device).map(({id}) => id) : [];
                return {id: line.id, number: line.number, name: line.name, device: line.device, laying: line.laying ?? null, direction: line.direction ?? null, load: line.load ?? null, cos: line.cos ?? null, ...(backup.length && {backup}),
                    cables: cables.map(({id, type, length, inherited}) => ({id, type, length_with_lifting_m: round(length), ...(inherited && {through_box: true})})),
                    length_with_lifting_m: metres(cables), length_with_reserve_m: round(wiringLayers.withReserve(length))};
            })
        };
    }

    define('get_boards', {
        kind: 'read',
        description: 'Electrical boards with their contents: devices from the inlet down ("from" = the device that feeds it, "depth" = level), lines with cables and metres, "backup" = generators and inverters that can feed the line without the grid, used DIN modules ("missing" = do not fit at all, "unplaced" = do not fit on the rails in this order). "protection" = what protects the whole board: IDs of the devices, "no" = the user does without it, null = not decided. "undecided" = what nobody has said yet about the supply and the protection ("inlet" = neither the rating of the main breaker nor the allowed power). The user answers it in the section «Ввод и защита» at the top of the window «Щиты»: point to it and never guess. What they tell you goes into set_board and set_board_protection. "groups_from" = the device behind which new groups belong, null = the inlet. Also power cables without a line, and board symbols on the plan that have no board yet. Cables behind junction boxes take the line of the cable that comes in ("through_box").',
        run(args, bridge) {
            manager_lining.project_update_length();
            const survey = boardModel.survey();
            const list = boardModel.all();
            return {
                revision: bridge.revisionOf(bridge.copy()), boards: list.map(board => boardReport(board, survey)),
                cables_without_line: survey.free.map(({id, type, length}) => ({id, type, length_with_lifting_m: round(length)})),
                cables_between_lines: [...survey.conflicts].map(([id, lines]) => ({id, lines})),
                symbols_without_board: boardModel.unfilled()
            };
        }
    });

    // What is wrong with the boards: by the codes and by the calculation of the lines, the worst first.
    function boardFindings() {
        const survey = boardModel.survey(), order = ['must', 'advice', 'unknown'];
        return [...boardChecks.check(survey), ...circuitCalc.check(survey)].sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
    }

    define('check_boards', {
        kind: 'read',
        description: 'Compares the boards with the Ukrainian codes ДБН В.2.5-23:2025 and ПУЕ:2026: breaker against cable section, RCD and arc fault protection of sockets, bathrooms and stoves, selectivity, surge protection, voltage drop, tripping at a short circuit, load of the inlet, cables too near to risers of gas, heating and water. "level": must = the code demands it, advice = it recommends it, unknown = something is not filled in, so it was not checked. "clause" is the place in ДБН unless ПУЕ is named. get_line_calculations gives the numbers behind it. It changes nothing: tell the user, and let the user decide.',
        run(args, bridge) {
            return {revision: bridge.revisionOf(bridge.copy()), findings: boardFindings()};
        }
    });

    // The breaker that the codes ask for, for agents. null = the line has no power cable.
    function breakerOf(result, survey, reach, consumers) {
        const choice = circuitCalc.choose(result, survey, reach, consumers), down = value => Math.floor(value * 100) / 100;
        if (!choice) return null;
        const {current, least, greatest, limits, curve, loops, poles, leakage, afdd, breaking, obstacle, missing} = choice;
        return {
            current_a: current, curve, poles, rcd_ma: leakage, ...(afdd && {afdd}), breaking_ka: breaking && Math.ceil(breaking / 100) / 10, least_a: least, greatest_by_code_a: greatest, limits_a: limits,
            ...(!curve && loops && {loop_up_to_ohm: {B: down(loops.B), C: down(loops.C)}}), ...(obstacle && {none_because: obstacle}), missing
        };
    }
    const BREAKER = '"breaker" of a line = what the codes ask for, whatever stands there now (ПУЕ:2026 1.7.62, 1.7.82, 3.1.32, ДБН 7.24, 7.25, 7.27, 8.4, 13.1): "current_a" = the greatest rating within "limits_a" (the cable by the code, what the owner installs, an ordinary socket, a loop too high for a greater one); "rcd_ma" = the RCD that the line needs, true = any; "afdd" = it needs arc fault protection, one for the board will do; "curve" is null until the loops are measured: "loop_up_to_ohm" tells up to which loop B and C trip at once. '
        + '"none_because" = there is no such breaker: "load" = the cable must be thicker or the line divided, "loop" = the cable must be thicker or shorter, "section" = a cable under 1.5 mm², "phases" = five cores and no poles of the breaker, "tn_c" = it needs an RCD, which TN-C forbids. "missing" = what to ask the user for, until then the worst case counts';

    define('get_line_calculations', {
        kind: 'read',
        description: 'Calculates every line of the boards from the drawing. "current_a" goes by the load, or by the rating of the breaker while "load" is not given ("basis"). "voltage_drop_percent" is from the inlet to the farthest point; "drop_is_highest_possible" tells that a load is missing or phases may be unequal. "fault_a" and "fault_neutral_a" = short circuit L-PE and L-N there, "trip_a" = current that surely trips the breaker at once, "highest_loop_ohm" = the greatest impedance of either loop at the board with which it still does. "supply" = design power and current of the dwelling by ДБН В.2.5-23:2025, 6.1. null = something is missing: a measured loop, a load, the kind of the dwelling, the phases. Set them with set_board and set_board_lines, and never make them up: ask the user. check_boards tells which results break a rule. ' + BREAKER + '.',
        run(args, bridge) {
            manager_lining.project_update_length();
            const survey = boardModel.survey(), reach = circuitCalc.reaches(survey), results = circuitCalc.results(survey, reach), consumers = boardChecks.drawn();
            const known = (value, digits = 2, way = Math.round) => value === null || value === undefined ? null : way(value * 10 ** digits) / 10 ** digits;
            return {
                revision: bridge.revisionOf(bridge.copy()),
                boards: boardModel.all().map(board => {
                    const supply = circuitCalc.supply(board), inlet = circuitCalc.inletOf(board, reach);
                    return {
                        id: board.id, name: board.name, loop_ohm: known(inlet.loop, 4), loop_n_ohm: known(inlet.loopN, 4), greatest_fault_a: known(circuitCalc.greatestFault(board, inlet), 0),
                        supply: supply && {power_kw: known(supply.power), current_a: known(supply.current, 1), power_factor: supply.cos, phases: supply.phases, allowed_kw: board.allowed ?? null},
                        lines: results.filter(result => result.board === board).map(result => [result, breakerOf(result, survey, reach, consumers)]).map(([{line, three, current, basis, metres, whole, drop, why, trip, fault, faultN, highestLoop}, breaker]) => ({
                            id: line.id, number: line.number, name: line.name, phases: three ? 3 : 1, current_a: known(current, 1), basis, to_farthest_point_m: known(metres), ...(whole && {all_cables_counted: true}),
                            voltage_drop_percent: known(drop), ...(why.length && {drop_is_highest_possible: true}), trip_a: trip, fault_a: known(fault, 0, Math.floor), fault_neutral_a: known(faultN, 0, Math.floor),
                            highest_loop_ohm: known(highestLoop, 2, Math.floor), breaker
                        }))
                    };
                })
            };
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
        description: 'What to buy for a board: devices with the article of Hager when the catalogue has exactly such a device, fork comb busbars with the lengths of the pieces in modules, N bars for the inlet and for each RCD and the PE bar with the number of conductors and holes, blanks for the free places, WAGO connectors for its lines: "lines" tells how many of them are in the junction boxes of each line, "earth_in_sockets" how many join the earth in the back boxes of its sockets where the chain goes on, both by the number of the line. "hager_terminal" is a terminal of Hager that can replace the bars. "warnings" are in Ukrainian, as printed.',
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
                connectors: connectors.map(({article, ways, upTo, count, lines, sockets}) => ({
                    wago: article, conductors: ways, up_to_mm2: upTo, count, lines: Object.fromEntries(lines), ...(sockets.size && {earth_in_sockets: Object.fromEntries(sockets)})
                }))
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
            label_height: nullable({type: 'number', minimum: 8, maximum: 45, description: 'Height of the stickers in mm. Without it 20.'}),
            direction: nullable({type: 'string', enum: Object.keys(boardModel.DIRECTIONS), description: 'Whether the cables of this board run along the ceiling or the floor. null = as the plan says, see "wiring" of set_devices. A line may say something else, and cables to lamps always run along the ceiling.'}),
            tail: nullable({type: 'number', minimum: 0.15, maximum: 5, description: 'Spare in the board for every cable that comes in, m. null = by "places", and it changes with them: 0.8 up to 18, 1.2 up to 36 or if unknown, 1.5 up to 54, 1.8 above. A new board starts so. get_boards tells in "tail_m" what is counted.'}),
            earthing: nullable({type: 'string', enum: Object.keys(boardModel.SUPPLY.earthing.values), description: 'Earthing system. Ask the user: it cannot be seen on the plan.'}),
            phases: nullable({type: 'string', enum: Object.keys(boardModel.SUPPLY.phases.values), description: 'Phases that come into the board. Ask the user. Of no use with "fed_by".'}),
            inlet: nullable({type: 'number', minimum: 1, maximum: 6300, description: 'Rating, A, of a main breaker that stands before this board, e.g. at the meter on the staircase. One in the board is a device, see set_board_protection.'}),
            loop: nullable({type: 'number', minimum: 0.01, maximum: 2000, description: 'Impedance of the loop L-PE measured at the inlet of this board, ohms. Only a measured value.'}),
            loop_n: nullable({type: 'number', minimum: 0.01, maximum: 2000, description: 'Impedance of the loop L-N measured there, ohms. Only a measured value.'}),
            allowed: nullable({type: 'number', minimum: 0.1, maximum: 10000, description: 'Power that the grid operator allows, kW'}),
            declared: nullable({type: 'number', minimum: 0.1, maximum: 10000, description: 'For a house: rated power of all its appliances, lamps, heating and water heaters together, kW. Not the power that works at the same time.'}),
            dwelling: nullable({type: 'string', enum: Object.keys(boardModel.SUPPLY.dwelling.values), description: 'Kind of dwelling by ДБН В.2.5-23:2025, 6.1, for the design power of the inlet: studio = flat of 18-30 m2; gas, lpg, stove (electric, up to 8.5 kW), stove_large (up to 10.5 kW) = flat up to 100 m2; big_gas, big_stove = flat of 100-300 m2; garden = summer house; house, house_heated (fully heated by electricity) go by "declared"'})
        },
        run({id, ...values}) {
            if (values.item && !boardModel.SYMBOLS.includes(record('items', values.item).props.name)) throw new Error(`"${values.item}" is not a board symbol. Use list_objects with name "electric_shield" or "electric_shield_internal".`);
            return {board: boardModel.setBoard({id, ...values}).id};
        }
    });

    const CHOICES = Object.fromEntries(Object.entries(boardModel.PROTECTION).map(([what, {choices}]) => [what, [...Object.keys(choices), 'no']]));
    define('set_board_protection', {
        kind: 'edit',
        description: 'Put the protection of a whole board into its place at the inlet, or remember that the user does without it. The order is: main breaker, a branch with the surge protection, one arc fault device, an RCD of type S, then all that the board had before. '
            + 'The new devices have what follows from the choice and the phases; set the rest with set_board_devices. These are decisions of the user: "protection" and "undecided" of get_boards tell which are open.',
        input: {
            board: text('ID of a board with its own supply. One that has "fed_by" is protected from there; its own devices go into set_board_devices.'),
            breaker: {type: 'number', minimum: 1, maximum: 6300, description: 'Adds a main breaker of this rating, A, to the board. If it stands before the board, use "inlet" of set_board instead.'},
            spd: nullable({type: 'string', enum: CHOICES.spd, description: 'Surge protection by its type. "no" = none, null = not decided'}),
            rcd: nullable({type: 'string', enum: CHOICES.rcd, description: 'RCD against fire by its residual current, mA, type S. "no" = none, null = not decided'}),
            afdd: nullable({type: 'string', enum: CHOICES.afdd, description: 'Arc fault protection: "common" = one for the board, "lines" = one behind the device of every line that has none. "no" = none, null = not decided'})
        },
        required: ['board'],
        run({board, ...given}) {
            const chosen = ['breaker', ...Object.keys(CHOICES)].filter(what => what in given);
            if (!chosen.length) throw new Error('Give "breaker", "spd", "rcd" or "afdd".');
            if (boardModel.get(board).fed_by) throw new Error('This board is fed by another one. Use that board, or set_board_devices for devices of this one.');
            return {devices: Object.fromEntries(chosen.map(what => [what, boardModel.protect(board, what, given[what]).map(({id}) => id)]).filter(([, ids]) => ids.length))};
        }
    });

    define('set_board_devices', {
        kind: 'edit',
        description: 'Add devices to a board, or change those whose "id" is given. Chain them with "from". An RCD may feed several breakers; a surge protection device (spd) is a branch and feeds nothing. New devices go last; "order" rearranges them. Never guess a rating: take what "breaker" of get_line_calculations gives for the line, ask the user for what it misses, or leave it out.',
        input: {
            board: text('Board ID'),
            devices: list(object({
                id: text('Device to change. Omit to add one.'),
                key: text('Any name for a new device, so that later entries of this call can use it in "from".'),
                kind: {enum: Object.keys(boardModel.KINDS), description: 'breaker = MCB, rcd = RCD without overcurrent protection, rcbo = RCD with a breaker, afdd = arc fault detection (a combined one also has "curve" for its breaker and "leakage" for its RCD), spd = surge protection, switch = load switch, changeover = change-over switch between two supplies ("from" = position I, "reserve" = position II), generator and inverter = sources beside the board that take no modules; an inverter may have "from", its mains input, a generator may not, other = describe it in "name".'},
                from: nullable(text('ID or key of the device that feeds it. null = the inlet of the board. For a new group take "groups_from" of get_boards, else it stands beside the protection of the board.')),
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
                direction: nullable({type: 'string', enum: Object.keys(boardModel.DIRECTIONS), description: 'Whether the cables of this line run along the ceiling or the floor, those behind its junction boxes too. null = as the board says.'}),
                load: nullable({type: 'number', minimum: 1, maximum: 1000000, description: 'Design power of the line, W: what works on it at the same time. Ask the user.'}),
                cos: nullable({type: 'number', minimum: 0.1, maximum: 1, description: 'Power factor of this load. Without it 1.'}),
                cables: {type: 'array', items: text('Cable ID'), maxItems: 200, description: 'All cables of the line; replaces the previous list. Cables behind a junction box need not be listed.'}
            }), 'Lines')
        },
        required: ['board', 'lines'],
        run({board, lines}) {
            for (const id of lines.flatMap(({cables}) => cables || [])) record('cables_socket', id);
            return {lines: lines.map(line => boardModel.setLine(board, line).id)};
        }
    });

    // ---- a whole wiring at once ----

    const drawingOf = ({type, matrix, items}) => JSON.stringify([type, matrix, items]);

    // What a change must not take from the user: every cable and light group on the plan with all that follows from its surroundings.
    const wiringNow = () => cableGeometry.inOnePass(() => {
        const {owner, conflicts} = boardModel.survey(); // it also brings the lengths up to date
        const cables = Object.values(CABLES_SOCKET).map(cable => [`cables_socket ${cable.id}`, {
            id: cable.id, drawing: drawingOf(cable), boxes: JSON.stringify([...boardModel.reached(cable)].sort()), line: conflicts.has(cable.id) ? [...conflicts.get(cable.id)].sort().join(', ') : owner.get(cable.id)?.line,
            metres: round((cable.length_cables || 0) + (cable.length_lifting || 0)), lies: cableGeometry.liesOn(cable), source: cableGeometry.directionOf(cable).source
        }]);
        return new Map([...cables, ...Object.values(CABLES).map(group => [`cables ${group.id}`, {id: group.id, drawing: drawingOf(group), keys: JSON.stringify([group.control_keys, group.color_custom])}])]);
    });

    const isSwitchPost = ({name}) => cabling_socket.switches.includes(name); // as the power cables of the core see it, with the master switch

    // Is it another cable now? Its metres alone do not tell it: the spare in a board is a part of them, and no cable moves because of that.
    const isOther = (is, was) => !was || ['drawing', 'boxes', 'line', 'lies'].some(what => is[what] !== was[what]);

    // The post that a cable to this device goes to. In a frame of sockets, or of switches, it is the first one.
    function postFor(lining, id) {
        const posts = ITEMS[id]?.props.socket_group;
        return resolveEnd(lining, {id: posts?.length > 1 && new Set(posts.map(isSwitchPost)).size === 1 ? `${id}|s|${posts[0].id}` : id}).id;
    }
    const postOf = id => {
        const [item, post] = id.split('|s|');
        return ITEMS[item]?.props.socket_group?.find(({id}) => id === post);
    };
    // All switches of one frame are one place for a cable, and so are all its sockets.
    const placeOf = id => postOf(id) ? `${id.split('|s|')[0]} ${isSwitchPost(postOf(id)) ? 'switches' : 'sockets'}` : id;

    // Finds the ways of cables on this plan. cable-routes.js knows only geometry, so everything about the editor is here.
    function planRoutes({along, in_walls: mayStayInWalls = true, avoid}, lining, lights, addBox) {
        const itemOf = id => ITEMS[id.split('|s|')[0]], unwanted = new Set(avoid || [...boardChecks.bathrooms()].map(({id}) => id));
        for (const id of avoid || []) record('rooms2', id);
        const columns = Object.values(PILLARS).filter(({role, polygon}) => ['pillar', 'gypsum'].includes(role) && polygon?.length > 2), isFree = ({inRoom}) => Number(inRoom) === 1;
        const walls = Object.values(WALLS).filter(({archive, demount}) => Number(archive) !== 1 && Number(demount) !== 1);
        const islands = [...walls, ...columns].filter(({polygon}) => polygon?.length > 2).filter(isFree).map(({polygon}) => ({polygon: polygon.map(position), pc: LIB.center(polygon[0], polygon[2])}));
        const rooms = Object.values(ROOMS2).filter(({polygon}) => polygon?.length > 2).map(({id, polygon}) => ({
            id, polygon: polygon.map(position), avoid: unwanted.has(id), islands: islands.filter(({pc}) => wayfinder.isInside(pc, polygon)).map(island => island.polygon)
        }));
        const holes = walls.flatMap(({p1, p2, holes}) => Object.values(holes || {}).filter(({type, demount}) => type !== 'ventHole' && !demount).map(({type, group, p1d, width, height, door_height, floor_height}) => {
            const length = LIB.distance(p1, p2), sill = Number(floor_height) || 0, lintel = Number(params.total_height) - sill - Number(height ?? door_height);
            return {width, point: {x: p1.x + (p2.x - p1.x) * p1d / length, y: p1.y + (p2.y - p1.y) * p1d / length}, isTall: lintel < 10, isShut: lintel > 0.1 || /^french|glass/.test(type),
                isDoor: !(group === 'windows' || /window|windoor/.test(type)) || /^french/.test(type) && sill < 5};
        }));
        const doors = holes.filter(({isDoor}) => isDoor), windows = holes.filter(({isDoor}) => !isDoor);
        const groups = [...Object.values(CABLES).map(({items}) => Object.entries(items)).map(items => ({switches: items.filter(([, type]) => type === 'switch').map(([id]) => id), lamps: items.filter(([, type]) => type !== 'switch').map(([id]) => id)})),
            ...lights.map(({switches, lamps}) => ({switches: switches.map(id => postFor(lining, id)), lamps}))];
        const isBoard = ({props}) => boardModel.SYMBOLS.includes(props.name) || /^electric_box/.test(props.name);
        const symbols = () => Object.values(ITEMS).filter(item => item.polygon?.length && isBoard(item)).map(({polygon}) => polygon);
        const taken = Object.values(ITEMS).filter(isBoard).map(({props}) => props.pc), ZONES = [[15, 45], [100, 130]]; // ДБН В.2.5-23:2025, Е.2.1: where a cable may go along a wall from one device to the next
        const pipes = boardChecks.pipes(), BESIDE = 2000; // centimetres of cable that it is worth not to go down a wall along a riser
        const isBeside = ({props: {id_room, projection, pc}}) => pipes.some(({polygon, room, beside}) => (!room || room === id_room) && wayfinder.gapTo(polygon, projection || pc) < beside);

        return ({from, to, scheme}, way) => {
            const twice = [from, ...to].find((id, i, all) => all.indexOf(id) !== i);
            if (twice) throw new Error(`"${twice}" is there twice.`);
            const places = new Map([from, ...to].map(id => postFor(lining, id)).reverse().map(id => [placeOf(id), id])); // of two posts in one place the first counts
            const [start, ...targets] = [...places.values()].reverse(), ends = [start, ...targets], nets = new Map();
            if (!targets.length) throw new Error('"from" and "to" are one place.');
            const crossed = new Set(groups.flatMap(({switches}) => switches).filter(id => /_cross/.test(postOf(id)?.name)).map(placeOf)); // any post of the frame that is used
            const own = groups.map(({switches, lamps}) => ({switches: [...new Set(switches.map(id => places.get(placeOf(id))))].filter(id => targets.includes(id)), lamps: lamps.filter(id => targets.includes(id))}))
                .filter(({switches, lamps}) => switches.length && lamps.length);
            // A lamp in two groups hangs on one switch.
            own.forEach((group, i) => { group.lamps = group.lamps.filter(id => !own.slice(0, i).some(({lamps}) => lamps.includes(id))); });
            const net = isUp => {
                if (!nets.has(isUp)) nets.set(isUp, wayfinder.network({
                    rooms, doors, windows, pipes, solids: columns.map(({polygon}) => polygon), devices: ends.map(id => ({id, point: lining.get_point('', itemOf(id), id), room: itemOf(id).props.id_room})),
                    blocks: symbols(),
                    spots: isUp ? Object.values(ITEMS).filter(item => mountingHeights.hangsOnCeiling(item) || item.props.name === 'electric_box').map(({props}) => props.pc) : []
                }, {way: isUp ? 'ceiling' : 'floor', along}));
                return nets.get(isUp);
            };
            const inWall = (a, b) => {
                const items = [a, b].map(itemOf), heights = items.map(mountingHeights.heightOf), [p, q] = items.map(({props}) => props.projection), [one, other] = [a, b].map(id => net(true).ends.get(id).wall);
                if (!mayStayInWalls || !one || one !== other || items.some(({props}) => props.name !== 'socket_group') || !ZONES.some(([low, high]) => heights.every(height => height >= low && height <= high))) return null;
                // A box or a board on the way would take in the bend. One on the other face of the wall does not.
                const steps = p && q ? Math.ceil(LIB.distance(p, q) / 5) : 0, stretch = Array.from({length: Math.max(steps - 1, 0)}, (_, i) => (i + 1) / steps).map(t => ({x: p.x + (q.x - p.x) * t - one.n.x, y: p.y + (q.y - p.y) * t - one.n.y}));
                if (!p || !q || LIB.distance(p, q) < 2 * APART || symbols().some(polygon => stretch.some(point => LIB.isPointOverPolygon(point, polygon))) || !wiringLayers.isOneWall(...items) || wiringLayers.isBlocked(...items)) return null;
                if (pipes.some(({polygon, room, across}) => (!room || room === one.room.id) && wayfinder.gapTo(polygon, p, q) < Math.max(across, 5))) return null; // nor can the wall be cut behind a duct
                return {points: [{x: (p.x + q.x) / 2 - one.n.x, y: (p.y + q.y) / 2 - one.n.y}], length: LIB.distance(p, q) + Math.abs(heights[0] - heights[1])};
            };
            // The chain can come to such a device through the wall, from a neighbour. Where there is none, a longer way to the others helps nothing.
            const detours = new Set(targets.filter(id => isBeside(itemOf(id)) && targets.some(other => other !== id && inWall(id, other))));
            return wayfinder.plan({from: start, to: targets, scheme}, {
                net, groups: own.filter(({lamps}) => lamps.length), openings: holes, taken, pipes,
                isUp: ids => way === 'ceiling' || ids.some(id => mountingHeights.needsCeiling(itemOf(id))),
                isEnd: id => isBoard(itemOf(id)),
                isCross: id => crossed.has(placeOf(id)),
                rise: (id, isUp) => mountingHeights.hangsOnCeiling(itemOf(id)) ? 0 : mountingHeights.rise(itemOf(id), isUp) + (detours.has(id) ? BESIDE : 0),
                inWall,
                addBox(point) {
                    const id = addBox(point);
                    taken.push(point);
                    ends.push(id);
                    nets.clear();
                    return id;
                }
            });
        };
    }

    const inputsOf = name => commands.get(name).inputSchema.properties, itemsOf = (name, field) => inputsOf(name)[field].items.properties;
    const KEY = text('Any name for it, so that other entries of this call can use it instead of an ID');
    define('draw_wiring', {
        kind: 'edit',
        sheet: 'cables',
        preview: true,
        destructive: true, // "may_extend", and an entry of "lines" or "devices" with "id"
        description: 'Draw the wiring of many devices as one undo step: junction boxes, power cables, light groups, and the devices and lines of one board. Either all of it is drawn or nothing. '
            + 'Cables and light groups that are on the plan already stay exactly as they are: a path that would join one is refused, unless "may_extend" names it. '
            + 'Only the spare in the board is a part of their metres too: where this call changes it, "notices" tells how much longer or shorter they get. '
            + 'With "preview": true nothing stays on the plan, and the reply tells the metres and what check_boards would find: compare variants this way and show them to the user before drawing. With "lines" it tells the breaker for each of them too, see get_line_calculations: leave "device" out, look, then draw with "devices". '
            + 'Cables that meet at a socket or a lamp become one cable; at a board or a junction box each stays a cable of its own.',
        input: {
            boxes: list(object({key: KEY, name: {enum: ['electric_box_wall', 'electric_box'], description: 'electric_box_wall = in a wall (default), electric_box = free, on the ceiling or the floor'},
                x: {type: 'number'}, y: {type: 'number'}, height: number('Mounting height in cm. A box in a wall hangs 30 cm below the ceiling unless set.', {minimum: 0})}, ['key', 'x', 'y']), 'New junction boxes'),
            cables: list(object({key: KEY, type: text('Type of a cable of this sheet from search_catalog, e.g. "wire_3_25"'),
                path: {...inputsOf('connect').path, description: 'As in connect: two or more ends and bends. "id" may be the key of a box of this call.'}}, ['type', 'path']), 'Cables in the order of drawing'),
            routes: list(object({key: KEY, type: text('Type of a power cable, e.g. "wire_3_25"'), from: text('Where it starts: a board symbol, a junction box or the key of one. Default: the symbol of "board".'),
                to: list(text('Device ID'), 'Sockets, switches, lamps and other devices, in any order. A lamp gets its cable from the switch of its light group, on the plan or in "lights", if that switch is in "to" as well.'),
                scheme: {enum: Object.keys(wayfinder.SCHEMES), description: Object.entries(wayfinder.SCHEMES).map(([name, title]) => `${name} = ${title}`).join('; ') + '. Boxes hang 30 cm below the ceiling, so these cables run along it.'}
            }, ['key', 'type', 'to', 'scheme']), 'Cables whose ways are found here, instead of drawing them point by point in "cables". One entry for one line of the board. They go round risers and air ducts on the plan. Compare schemes with "preview".'),
            way: {enum: Object.keys(DIRECTIONS), description: 'Whether "routes" run along the floor or the ceiling where neither their line nor their board has a "direction". It changes the setting of the whole plan. Default: as the plan says now. Cables to lamps always run along the ceiling. On the floor they go through doorways; where there is none, through the wall, and "notices" says so.'},
            along: {enum: ['walls', 'straight'], description: 'walls = parallel to the walls, in the zones of ДБН В.2.5-23:2025, annex Е (default); straight = the shortest way over the slab, as ПУЕ:2026 2.1.14 allows'},
            in_walls: {type: 'boolean', description: 'Lead a chain straight through the wall between neighbours on it that hang 15 to 45 or 100 to 130 cm high. Default true.'},
            avoid: {type: 'array', items: text('Room ID'), maxItems: 100, description: 'Rooms that cables to other rooms go round, unless that takes more than about 20 m. Junction boxes for their devices hang outside of them. Default: bathrooms; [] = none.'},
            lights: list(object({switches: list(text('Post ID of a switch'), 'One switch, or all two-way switches of the group', {maxItems: 20}), lamps: list(text('Lamp ID'), 'Lamps that they turn on together'),
                key: {...inputsOf('set_light_group').key, description: 'Key of the first switch'}, color: inputsOf('set_light_group').color}, ['switches', 'lamps']), 'Which switch turns on which lamps. This is no cable: draw the cable to the switch and to the lamps in "cables" too.'),
            board: object(Object.fromEntries(Object.entries(inputsOf('set_board')).filter(([name]) => name !== 'revision')), [], 'The board for "devices" and "lines", as in set_board: {"id"} of one that exists, or the fields of a new one, e.g. {"item": symbol ID}'),
            devices: {...inputsOf('set_board_devices').devices, description: 'As in set_board_devices. An entry with "id" changes a device that is there.'},
            lines: list(object({...itemsOf('set_board_lines', 'lines'), device: nullable(text('ID or key of a device')),
                cables: {...itemsOf('set_board_lines', 'lines').cables, description: 'IDs of cables or keys of this call. Cables behind a junction box need not be listed.'}}), 'As in set_board_lines. An entry with "id" changes a line that is there.'),
            may_extend: list(text('ID'), 'Cables and light groups on the plan that the user allows to change'),
            preview: {type: 'boolean', description: 'true = only calculate. Default false.'}
        },
        run({boxes = [], cables: given = [], routes = [], way, lights = [], board, devices = [], lines = [], may_extend: open = [], preview = false, ...settings}, bridge, notices) {
            if (![boxes, given, routes, lights, devices, lines].some(({length}) => length)) throw new Error('Nothing to draw. Give "routes", "boxes", "cables", "lights", "devices" or "lines".');
            if ((devices.length || lines.length) && !board) throw new Error('"devices" and "lines" need "board": {"id"} of a board, or the fields of a new one.');
            for (const [name, entries, isTaken] of [['boxes', boxes, key => ITEMS[key]], ['cables', [...given, ...routes], key => CABLES_SOCKET[key]], ['devices', devices, boardModel.findDevice]]) {
                const keys = entries.map(({key}) => key).filter(Boolean), twice = keys.find((key, i) => keys.indexOf(key) !== i), taken = keys.find(isTaken);
                if (twice) throw new Error(`Two "${name}" have the key "${twice}". Give each its own.`);
                if (taken) throw new Error(`"${taken}" is an ID on the plan already. Choose another key for "${name}".`);
            }
            for (const id of open) if (!CABLES_SOCKET[id] && !CABLES[id]) throw new Error(`No cable or light group "${id}" for "may_extend".`);

            const labelled = (label, work) => {
                try {
                    return work();
                } catch (error) {
                    error.message = `${label}: ${error.message}`;
                    throw error;
                }
            };
            const standing = wiringNow(), cablesOf = new Map(), placed = new Map();
            // Draws one path and returns the IDs that it is made of now. An earlier cable of this call may have grown or have become a part of another.
            const draw = (label, collection, type, path) => labelled(label, () => {
                const records = () => new Map(Object.values(storages()[collection]).map(line => [line.id, drawingOf(line)])), before = records(), itemsOf = new Map(Object.values(storages()[collection]).map(({id, items}) => [id, Object.keys(items)]));
                drawLine(type, path, notices);
                const now = records(), own = [...now.keys()].filter(id => now.get(id) !== before.get(id));
                const joined = [...before.keys()].find(id => now.get(id) !== before.get(id) && standing.has(`${collection} ${id}`) && !open.includes(id));
                if (joined) {
                    throw new Error(`this path would join "${joined}", which is on the plan already, and that would change. Start from a board, a junction box or a device without a cable. If the user wants to change it, name it in "may_extend".`);
                }
                const survivor = id => now.has(id) ? id : own.find(other => itemsOf.get(id).every(item => item in storages()[collection][other].items));
                if (collection === 'cables_socket') for (const [key, ids] of cablesOf) cablesOf.set(key, [...new Set(ids.map(survivor))]);
                return own;
            });

            boxes.forEach(({key, name = 'electric_box_wall', x, y, height}) => labelled(`Box "${key}"`, () => {
                placed.set(key, createItem({name, x, y, ...(height !== undefined && {props: {over_floor: {value: height}}})}));
                try {
                    checkHeights([placed.get(key)]);
                } catch (error) {
                    throw new Error(error.message.replace(/Pass \{"over_floor".*?with at most/, 'Pass "height" of at most'));
                }
            }));
            const [power] = lineTools().filter(({name}) => name === 'wire_3_25').map(({lining}) => lining), endOf = end => 'id' in end && placed.has(end.id) ? {...end, id: placed.get(end.id)} : end;
            const cables = [...given], ways = [], symbol = board?.item || (board?.id && boardModel.get(board.id).item);
            // The first wire_3_25 at a board tells which board decides. On a plan without cables it comes with this call, else the cables there keep their way.
            const isBoard = id => cableGeometry.shields().some(({props}) => props.id === id), isFirst = ({type}) => type === 'wire_3_25';
            const feeding = !Object.keys(CABLES_SOCKET).length && [...given.filter(isFirst).flatMap(({path}) => path.map(({id}) => id)), ...routes.filter(isFirst).map(({from}) => from || symbol)].find(isBoard), wiring = way || cableGeometry.planDirection(ITEMS[feeding]);
            // The board gets its settings, devices and lines before the cables are there, with the keys of this call for IDs. So a route can ask which way
            // it has to take by the same rules by which the editor will count its cables.
            const keys = new Set([...given, ...routes].map(({key}) => key)), made = {devices: [], lines: []};
            if (board) {
                const all = lines.flatMap(({cables = []}) => [...new Set(cables)]), twice = all.find((id, i) => all.indexOf(id) !== i);
                if (twice) throw new Error(`"${twice}" is in two entries of "lines". A cable belongs to one line.`);
                for (const id of all) if (!keys.has(id)) record('cables_socket', id);
                made.board = board.id && Object.keys(board).length === 1 ? boardModel.get(board.id).id : commands.get('set_board').run(board).board;
                if (devices.length) made.devices = commands.get('set_board_devices').run({board: made.board, devices}).devices;
                const deviceOf = new Map(devices.map(({key}, i) => [key, made.devices[i]]));
                made.lines = lines.map(({device, ...line}) => boardModel.setLine(made.board, {...line, ...(device !== undefined && {device: deviceOf.get(device) ?? device})}).id);
            }
            const itemOf = id => endOf({id}).id.split('|s|')[0], drafts = [...given.map(({key, type, path}, i) => ({id: key ?? `cables[${i}]`, type, ends: path.filter(({id}) => id).map(({id}) => itemOf(id))})),
                ...routes.map(({key, type, from = symbol, to}) => ({id: key, type, ends: [from, ...to].filter(Boolean).map(itemOf)}))];
            const owners = boardModel.owners(drafts), ownWays = new Map(drafts.slice(given.length).map(({id, ends}) => [id, cableGeometry.ownWay(id, ends, () => owners)]));
            const whose = own => !own || own.source === 'plan' ? 'the plan' : (own.source === 'line' ? `line ${own.line.number} of ` : '') + `the board "${own.board.name}"`;
            const isSaidHere = ({source, board: {id}, line}) => source === 'line' ? lines[made.lines.indexOf(line.id)]?.direction : made.board === id && board.direction;
            if (routes.length) {
                let name, count;
                const find = planRoutes(settings, power, lights, point => {
                    const id = createItem({name: 'electric_box_wall', ...point});
                    do {
                        count++;
                    } while (placed.has(`${name}: box ${count}`));
                    placed.set(`${name}: box ${count}`, id);
                    checkHeights([id]); // where it hangs decides whether its cables lie on the floor or on the ceiling
                    return id;
                });
                for (const {key, type, from = symbol, to, scheme} of routes) labelled(`Route "${key}"`, () => {
                    [name, count] = [key, 0];
                    if (!from) throw new Error('give "from", or a "board" that has a symbol on the plan.');
                    const own = ownWays.get(key), legs = find({from: endOf({id: from}).id, to: to.map(id => endOf({id}).id), scheme}, own?.direction || wiring), holes = [];
                    if (own && way && way !== own.direction && !isSaidHere(own) && legs.some(({isUp}) => isUp !== (way === 'ceiling'))) {
                        throw new Error(`"way" is only for routes that follow the plan. This one follows ${whose(own)}, which has "direction": "${own.direction}". Leave "way" out, or change that "direction" if the user wants it.`);
                    }
                    for (const {point, depth, isUp} of legs.flatMap(({passages, isUp}) => passages.filter(({isDoor}) => !isDoor).map(passage => ({...passage, isUp})))) {
                        const same = holes.find(hole => hole.isUp === isUp && LIB.distance(hole.point, point) < 1);
                        if (same) same.cables++;
                        else holes.push({point, depth, isUp, cables: 1});
                    }
                    cables.push(...legs.map(leg => ({key, type, isUp: leg.isUp, path: [{id: leg.from}, ...leg.points, {id: leg.to}]})));
                    ways.push({key, way: legs.every(({isUp}) => isUp) ? 'ceiling' : legs.some(({isUp}) => isUp) ? 'both' : 'floor', order: legs.map(({to}) => [...placed].find(([, id]) => id === to)?.[0] || to), holes_in_walls: holes.map(({point, depth, cables: through}) => ({...position(point), depth: round(depth), cables: through}))});
                    const low = holes.filter(({isUp}) => !isUp);
                    if (low.length) notices.push(`Route "${key}" has to go through a wall at the floor, because no doorway leads there: ${low.map(({point}) => `x ${round(point.x)}, y ${round(point.y)}`).join('; ')}.`);
                });
            }
            checkHeights([...placed.values()]);
            refuseLoops(power, () => cables.forEach(({key, type, path}, i) => {
                const label = key ? `Cable "${key}"` : `cables[${i}]`, tool = lineTools().find(({name}) => name === type);
                if (tool?.lining !== power) throw new Error(`${label}: "${type}" is not a cable of the sheet "cables".` + suggest(type, other => lineTools().some(({name, lining}) => name === other && lining === power)));
                const drawn = draw(label, 'cables_socket', type, path.map(endOf)); // it can change the IDs that belong to the key
                cablesOf.set(key ?? i, [...new Set([...cablesOf.get(key ?? i) || [], ...drawn])]);
            }));
            // What these lines are made of now. A cable of the plan that has grown may have another ID: its line has followed it, and "cables" of this call has not.
            const used = lines.map(({cables}, i) => new Set(cables && boardModel.findLine(made.lines[i]).line.cables.flatMap(id => cablesOf.get(id) || [id])));
            used.forEach((ids, i) => {
                const other = used.findIndex((others, j) => j > i && [...ids].some(id => others.has(id)));
                if (other >= 0) throw new Error(`lines[${i}] and lines[${other}] would share a cable, because their paths meet at a device. A cable belongs to one line: start each line at the board or at a junction box.`);
            });
            lines.forEach(({cables}, i) => { if (cables) boardModel.setLine(made.board, {id: made.lines[i], cables: [...used[i]]}); });

            const main = cableGeometry.decidingShield(), says = cableGeometry.planDirection(main);
            if ((routes.length ? [...ownWays.values()].includes(null) : way) && says !== wiring) {
                const isLow = id => CABLES_SOCKET[id] && cableGeometry.directionOf(CABLES_SOCKET[id]).source === 'plan' && !wiringLayers.staysInWall(CABLES_SOCKET[id]);
                if (!main && [...cablesOf.values()].flat().some(isLow)) throw new Error('Without the symbol of a board the editor counts every cable along the floor. Put the symbol on the plan first, or pass "way": "floor".');
                if (main && !way) throw new Error(`With these cables the board "${main.props.id}" decides whether all cables lie along the floor or the ceiling, and it says ${says}. Pass "way": "${wiring}" to keep it as it is, or the other one.`);
                if (main) commands.get('set_devices').run({changes: [{ids: [main.props.id], wiring}]}, bridge);
            }
            // A route that has met another cable at a device is one with it, and then the other one may decide.
            cableGeometry.inOnePass(() => cables.filter(cable => 'isUp' in cable).forEach(({key, isUp, path}) => {
                const ends = [path[0].id, path.at(-1).id], cable = cablesOf.get(key).map(id => CABLES_SOCKET[id]).find(({items}) => ends.every(id => id in items));
                if (!cable || wiringLayers.staysInWall(cable)) return;
                const is = cableGeometry.directionOf(cable), own = ownWays.get(key), up = own ? `give ${whose(own)} "direction": "ceiling"` : 'pass "way": "ceiling"';
                if ((is.direction === 'ceiling') === isUp) return;
                if (is.source === 'device') throw new Error(`Route "${key}" was found along the floor, but it meets another cable, and both are one with "${mountingHeights.ceilingEnd(cable)}" at the ceiling. The editor counts all of it along the ceiling. Put that device into "to" of the route instead of drawing its cable apart, or ${up}.`);
                if (whose(is) === whose(own)) throw new Error(`Route "${key}" was found along the ceiling, but the editor counts its cable from "${ends[0]}" to "${ends[1]}" along the floor. Make a route of its own for that part, or ${up}.`);
                throw new Error(`Route "${key}" was found along the ${isUp ? 'ceiling' : 'floor'}, as ${whose(own)} says, but it meets another cable, and both are one that runs along the ${is.direction}, as ${whose(is)} says. Name them in one entry of "lines".`);
            }));
            const groups = lights.map(({switches: [first, ...others], lamps, key, color}, i) => {
                const label = `lights[${i}]`;
                let ids = draw(label, 'cables', 'cable', [first, ...lamps].map(id => ({id})));
                for (const id of others) ids = draw(label, 'cables', 'cable', [{id}, {id: lamps.at(-1)}]);
                const [group] = ids, post = resolveEnd(CABLES[group].getLining(), {id: first}).id;
                if (key || color) labelled(label, () => commands.get('set_light_group').run({group, color, ...(key && {switch: post, key})}));
                return group;
            });
            const swallowed = groups.findIndex((id, i) => !CABLES[id] || groups.indexOf(id) !== i);
            if (swallowed >= 0) throw new Error(`lights[${swallowed}] has a lamp or a switch in common with another entry, so both would be one group. Put them into one entry.`);

            const result = {boxes: Object.fromEntries(placed), light_groups: groups, ...(board && made)};

            manager_lining.project_update_length(); // the core counts only what it draws on the open sheet
            const now = wiringNow(), named = new Set(lines.flatMap(({cables = []}) => cables)), changed = new Set(lines.filter(({cables}) => cables).map(({id}) => id)), respared = []; // the agent names what moves to another line
            for (const [key, {id, ...was}] of standing) {
                const is = now.get(key), ask = ` If the user wants that, name "${id}" in "may_extend".`;
                if (is && !isOther(is, was) && is.metres !== was.metres) respared.push({id, is: is.metres, was: was.metres});
                if (open.includes(id)) continue;
                if (is.boxes !== was.boxes) throw new Error(`A new box would lie on the end of "${id}", which is on the plan already, and that cable would go into the box. Move the box.` + ask);
                if (was.line && is.line !== was.line && !named.has(id) && !changed.has(was.line)) throw new Error(`"${id}" belongs to line "${was.line}" of a board. In a junction box it would meet another line, and be of neither. Use a box of its own for every line.` + ask);
                if (!was.line && is.line && !named.has(id)) notices.push(`"${id}", which is on the plan already, hangs on a junction box that has got a feed, so it belongs to line "${is.line}" now.`);
                if (is.keys !== was.keys) throw new Error(`The light group "${id}" has this key of the switch already. Take another key.` + ask);
                if (is.lies !== was.lies) {
                    const why = is.source === 'plan' && was.source === 'plan' ? `because the plan has one setting for all cables, along the floor or the ceiling, and it would change. Pass "way": "${way === 'floor' ? 'ceiling' : way ? 'floor' : wiring}".`
                        : 'because this call changes the "direction" that it follows, of its line or of its board.';
                    throw new Error(`"${id}", which is on the plan already, would get another length: ${is.metres} m instead of ${was.metres} m, along the ${is.lies} now, ${why}` + ask);
                }
            }
            if (respared.length) {
                const first = respared.slice(0, 5).map(({id, is, was}) => `"${id}" ${is} m instead of ${was} m`).join(', '), more = round(respared.reduce((sum, {is, was}) => sum + is - was, 0));
                notices.push(`The spare in the board is another one now, so ${respared.length} of the cables that are on the plan already get another length, together ${Math.abs(more)} m ${more < 0 ? 'less' : 'more'}: ${first}${respared.length > 5 ? ' and so on' : ''}.`);
            }
            // Two ways between the same boards and boxes make a ring. The core refuses one only within a single cable.
            const joined = new Map(), rootOf = id => joined.has(id) ? rootOf(joined.get(id)) : id;
            const isOld = ({id}) => standing.get(`cables_socket ${id}`)?.boxes === now.get(`cables_socket ${id}`).boxes;
            for (const cable of Object.values(CABLES_SOCKET).sort((one, other) => isOld(other) - isOld(one))) {
                const [first, ...others] = [...boardModel.reached(cable).keys()];
                for (const other of others) {
                    if (rootOf(first) !== rootOf(other)) joined.set(rootOf(other), rootOf(first));
                    else if (!isOld(cable)) notices.push(`There are two ways between "${first}" and "${other}" now. One line must not make a ring, and two lines need a box each or partitions in it (ПУЕ:2026, 2.1.59).`);
                }
            }
            for (const cable of Object.values(CABLES_SOCKET).filter(cable => !isOld(cable))) {
                const place = boardModel.returnsTo(cable);
                if (place) notices.push(`One cable leaves "${place}" and comes back to it. A line must not make a ring.`);
            }
            const own = [...now].filter(([key, is]) => key.startsWith('cables_socket ') && isOther(is, standing.get(key))).map(([, {id}]) => id), metresOf = id => now.get(`cables_socket ${id}`).metres;
            const keysFor = id => [...cablesOf].flatMap(([key, ids]) => ids.includes(id) && typeof key === 'string' ? [key] : []), totals = {};
            for (const id of own) totals[CABLES_SOCKET[id].type] = round((totals[CABLES_SOCKET[id].type] || 0) + metresOf(id));
            // Of the lines of the named board "findings" tells this. Not of a cable without a line, nor of one that got its line from a junction box while
            // the call names no board.
            const near = boardChecks.nearPipes(), isTold = id => Boolean(board) && boardModel.findLine(now.get(`cables_socket ${id}`).line)?.board.id === result.board;
            for (const id of own.filter(id => !isTold(id))) {
                const name = `Cable "${keysFor(id)[0] ?? id}"`;
                for (const {pipe, kind, gap, least, device} of boardChecks.tooNear(near.filter(({cable}) => cable === id))) {
                    if (pipe.isDuct) notices.push(`${name} goes through the air duct "${pipe.id}". ПУЕ:2026, 2.1.15 allows that only across it and in a steel pipe.`);
                    else if (kind === 'behind') notices.push(`${name} lies in the wall beside the riser "${pipe.id}". How deep is not on the plan, and ПУЕ:2026, 2.1.77 asks for ${least} cm between them.`);
                    else notices.push(`${name} ${kind === 'along' ? `runs down the wall to "${device}"` : 'passes'} ${round(gap)} cm from the riser "${pipe.id}", and ПУЕ:2026, ${kind === 'along' ? '2.1.79' : '2.1.77'} asks for ${least} cm.`);
                }
            }
            const report = {...(ways.length && {routes: ways}), cables: own.map(id => ({...(!preview && {id}), keys: keysFor(id), type: CABLES_SOCKET[id].type, length_with_lifting_m: metresOf(id)})), metres_by_type: totals};
            if (lines.length) {
                const survey = boardModel.survey(), reach = circuitCalc.reaches(survey), consumers = boardChecks.drawn();
                report.breakers = circuitCalc.results(survey, reach).filter(found => found.board.id === result.board).map(found => ({number: found.line.number, name: found.line.name, ...breakerOf(found, survey, reach, consumers)}));
            }
            if (board) report.findings = boardFindings().filter(finding => finding.board === result.board).map(({level, rule, clause, text, line}) => ({level, rule, clause, text, ...(!preview && line && {line})}));
            return preview ? {preview: 'Nothing has been drawn. Repeat the call without "preview" to draw it.', boxes: Object.fromEntries([...placed].map(([key, id]) => [key, position(ITEMS[id].props.pc)])), ...report} : {...result, ...report};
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

    define('make_document', {
        kind: 'view', internal: true, description: 'A file for people, as base64.',
        input: {document: text('Kind of the document'), board: text('ID of the board')},
        required: ['document'],
        async run({document, board}) {
            const set = {board_pdf: 'diagram', board_parts_pdf: 'parts', board_labels_pdf: 'labels', board_protocol_pdf: 'protocol', board_csv: 'csv'}[document];
            if (set && !board) throw new Error(`"${document}" needs "board", an ID from get_boards.`);
            if (!set && board) throw new Error(`"${document}" is about the whole plan. Leave out "board".`);
            manager_lining.project_update_length();
            const {file, name} = set ? await boardsUi.file(boardModel.get(board), set) : document === 'plan_pdf' ? await planPrint.file() : window.equipmentCsv();
            const data = await new Promise((resolve, reject) => {
                const reader = Object.assign(new FileReader(), {onload: () => resolve(reader.result), onerror: () => reject(reader.error)});
                reader.readAsDataURL(file);
            });
            return {name, data: data.slice(data.indexOf(',') + 1)};
        }
    });

    define('replace_document', {
        kind: 'edit', internal: true, description: 'Replace the whole project.',
        input: {document: {type: 'object'}},
        required: ['document'],
        sheet: 'init',
        isOtherPlan: true,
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
