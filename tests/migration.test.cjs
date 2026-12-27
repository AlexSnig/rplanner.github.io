const assert = require('node:assert/strict');
const test = require('node:test');
const upgrade = require('../files/js/v2/legacy-plan.js');

const point = (x, y) => ({x, y});
const wall = (id, s, e) => ({id, s, e, label: 'init', depth: 10, height: 250, role: 'wall'});

test('22.5 T-junctions meet the face of the wall, openings stay centred', () => {
    const data = {
        walls: [wall('w', point(0, 0), point(100, 0)), wall('t', point(20, 0), point(20, 120))],
        items: [],
        doors: [{id: 'd', id_wall: 't', plan: 'init', type: 'single', opening: 'outer_left',
            s: point(20, 25), e: point(20, 105), width: 80, center: point(20, 65)}]
    };
    const result = upgrade(data);
    assert.equal(result.walls.w.plan, 'a');
    assert.deepEqual(result.walls.t.p1, point(20, 5));
    assert.equal(result.walls.t.holes.d.p1d, 60);
    assert.equal(result.walls.t.holes.d.depth, 4);
    assert.equal(data.walls[1].s.y, 0);
    assert.equal(upgrade(result), result);
    assert.throws(() => upgrade({v: 3}));
});

test('switch keys, colours, strip anchors, cable bends and branches survive import', () => {
    const sw = 'plate|s|double';
    const item = (id, name, x, plan = 'light') => ({
        id, name, center: point(x, 50), settings: {plan: {[plan]: 1}}
    });
    const input = {
        walls: [],
        items: [
            {...item('plate', 'socket_group', 1, 'light_connections'),
                socket_group: [{id: 'double', name: 'light_switch_double', cables: ['group']}]},
            item('lamp', 'lightspot', 2), item('stripA', 'electrospot_node', 3),
            item('stripB', 'electrospot_node', 4), item('bend', 'electrospot_node', 5, 'cables'),
            item('shield', 'electric_shield_internal', 6, 'cables')
        ],
        led_strips: [{id: 'strip', type: 'led_strip', vertexes: [{id: 'stripA'}, {id: 'stripB'}],
            items: {stripA: 'node', stripB: 'node'}, matrix: [[null, {length: 1}], [{length: 1}, null]]}],
        cables: [{id: 'group', type: 'light', control_number: 7, color_custom: '#123456',
            control_keys: {[sw]: 2}, switches: [sw], items: {[sw]: 'switch', strip: 'led_strip'},
            connections: {[sw]: {strip: {}}}, strips_connections: {['strip-' + sw]: ['stripA', '']}}],
        cables_socket: [{id: 'line', type: 'wire_3_15', length: 5,
            items: {shield: 'multi', bend: 'node', lamp: 'electrospot', stripB: 'electrospot'},
            connections: {shield: {bend: {lamp: {}, stripB: {}}}},
            points_connections: {'shield-bend': [{i: 1, d: 0.25}, '']}}]
    };
    const data = upgrade(input);
    assert.deepEqual(Object.keys(data.items), ['plate', 'lamp', 'shield']);
    const group = data.cables.group;
    assert.equal(group.control_keys[sw], 2);
    assert.equal(group.control_number, 7);
    assert.equal(group.color_custom, '#123456');
    assert.equal(group.vertexes[1].sc[sw], 'stripA');
    const line = data.cables_socket.line;
    assert.equal(line.length, 5);
    assert.deepEqual(line.vertexes[0].pp.bend, {i: 1, d: 0.25});
    assert.equal(line.matrix[1].filter(Boolean).length, 3);
    assert.deepEqual(line.matrix[1][3], line.matrix[3][1]);
    assert.deepEqual(line.vertexes[1].point, point(5, 50));
    assert.equal(line.items.lamp, 'lamp');
    assert.equal(line.vertexes[3].id, 'strip');
    assert.equal(line.vertexes[3].sc.bend, 'stripB');
    assert.equal(data.led_strips.strip.props.cables_socket.cable_wire_3_15_id, 'line');
    assert.equal(input.led_strips[0].props, undefined);
});

test('cables of warm floors and air conditioners and their pipes survive import', () => {
    const names = ['cables_warm_floor', 'cables_conditioner', 'pipes_conditioner', 'pipes_heat'];
    const line = {id: 'line', length: 3, items: {a: 'node', b: 'node'}, connections: {a: {b: {}}}};
    const node = (id, x) => ({id, name: 'electrospot_node', center: point(x, 0), settings: {plan: {warm_floor: 1}}});
    const data = upgrade({walls: [], items: [node('a', 0), node('b', 300)], ...Object.fromEntries(names.map(name => [name, [line]]))});
    for (const name of names) {
        assert.deepEqual(data[name].line.vertexes.map(vertex => vertex.point), [point(0, 0), point(300, 0)], name);
        assert.deepEqual(data[name].line.matrix[0][1], {length: 1}, name);
    }
});

test('the height of the room is a number, 270 cm when an old plan has none', () => {
    const height = total_height => upgrade({walls: [], items: [], total_height}).total_height;
    assert.deepEqual(['250', 300, undefined].map(height), [250, 300, 270]);
});

test('the edges of ceilings are converted, also in plans that were converted without them', () => {
    const edges = () => [{s: point(0, 0), e: point(30, 40)}, {s: point(30, 40), e: point(0, 40)}, {s: point(0, 40), e: point(0, 0)}];
    const room = () => ({id: 'r', plan: 'init', ceilings: [{id: 'c', edges: edges()}, {id: 'none'}]});
    const expected = [
        {p1: point(0, 0), p2: point(30, 40), c: point(15, 20), length: 50},
        {p1: point(30, 40), p2: point(0, 40), c: point(15, 40), length: 30},
        {p1: point(0, 40), p2: point(0, 0), c: point(0, 20), length: 40}
    ];
    const old = {walls: [], items: [], rooms2: [room()]};
    const plan = upgrade(old);
    assert.deepEqual(plan.rooms2.r.ceilings, [{id: 'c', edges: expected}, {id: 'none'}]);
    assert.deepEqual(old.rooms2, [room()], 'the imported file stays as it was');

    const saved = {v: 3, walls: {}, items: {}, rooms2: {r: room(), empty: {id: 'empty'}}};
    assert.deepEqual(upgrade(saved).rooms2.r.ceilings[0].edges, expected);
    assert.deepEqual(upgrade(JSON.parse(JSON.stringify(saved))), saved, 'the second pass changes nothing');
});
