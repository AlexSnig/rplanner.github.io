// The ways of cables, on flats made up here: places are in centimetres, y grows down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const routes = createRequire(import.meta.url)('../files/js/v2/cable-routes.js');
const box = (id, x1, y1, x2, y2, more) => ({ id, polygon: [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }], ...more });
const at = (id, x, y, room) => ({ id, point: { x, y }, room });
// Two rooms with a corridor below them. The walls are 10 cm thick.
const rooms = [box('left', 0, 0, 400, 300), box('right', 410, 0, 800, 300), box('hall', 0, 310, 800, 430)];
const doors = [{ point: { x: 200, y: 305 }, width: 80 }, { point: { x: 600, y: 305 }, width: 80 }];
const devices = [at('board', 5, 370, 'hall'), at('a', 100, 5, 'left'), at('b', 300, 5, 'left'), at('c', 700, 5, 'right'), at('lamp', 200, 150, 'left'), at('lamp 2', 600, 150, 'right')];
const flat = (options, more = {}) => routes.network({ rooms, doors, devices, ...more }, options);
const metres = points => points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i].x, p.y - points[i].y), 0) / 100;
const near = (actual, expected, by = 0.05, text = '') => assert(Math.abs(actual - expected) <= by, `${actual} instead of ${expected} ${text}`);

test('on the floor a cable goes through the doorways and keeps to the zones', () => {
  const net = flat({ way: 'floor' }), { points, passages } = net.route('board', 'c');
  assert.deepEqual(passages.map(({ isDoor }) => isDoor), [true]);
  assert(Math.abs(passages[0].point.x - 600) <= 25 + 0.01, 'at least 15 cm from the side of the doorway');
  near(passages[0].point.y, 305, 0.01);
  for (const p of points.slice(1, -1)) {
    const room = rooms.find(({ polygon }) => routes.isInside(p, polygon)), [a, , c] = room.polygon;
    const gap = Math.min(p.x - a.x, c.x - p.x, p.y - a.y, c.y - p.y);
    assert(gap >= 20, `${gap} cm from a wall`);
  }
  const between = net.route('a', 'c');
  assert.deepEqual(between.passages.map(({ point }) => Math.round(point.x / 100)), [2, 6], 'out of one room and into the other');
});

test('where no doorway leads, the floor way goes through a wall and says so', () => {
  const { passages } = flat({ way: 'floor' }, { doors: doors.slice(0, 1) }).route('board', 'c');
  const holes = passages.filter(({ isDoor }) => !isDoor);
  assert.equal(holes.length, 1);
  near(holes[0].depth, 10, 0.01);
});

test('under the ceiling a cable goes through the wall at a right angle, and not at a corner', () => {
  for (const along of ['walls', 'straight']) {
    const net = flat({ way: 'ceiling', along }), { points, passages } = net.route('a', 'c');
    assert.equal(passages.length, 1, along);
    assert.equal(passages[0].isDoor, false);
    near(passages[0].point.x, 405, 0.2);
    assert(passages[0].point.y >= 30 && passages[0].point.y <= 270, along);
    const i = points.findIndex(p => p.x > 405);
    near(points[i].y, points[i - 1].y, 0.5);
  }
});

test('along the walls every stretch is parallel to a wall, straight is never longer', () => {
  const pairs = [['board', 'a'], ['board', 'c'], ['a', 'b'], ['a', 'c'], ['b', 'c']], lamps = [['a', 'lamp'], ['lamp', 'lamp 2']];
  for (const way of ['ceiling', 'floor']) {
    const walls = flat({ way, along: 'walls' }), straight = flat({ way, along: 'straight' });
    for (const [a, b] of way === 'floor' ? pairs : [...pairs, ...lamps]) {
      const one = walls.route(a, b).points, other = straight.route(a, b).points;
      for (let i = 1; i < one.length; i++) assert(Math.min(Math.abs(one[i].x - one[i - 1].x), Math.abs(one[i].y - one[i - 1].y)) < 0.5, `${way} ${a} ${b} ${JSON.stringify(one)}`);
      assert(metres(other) <= metres(one) + 0.01, `${way} ${a} ${b}`);
    }
  }
  near(metres(flat({ along: 'straight' }).route('b', 'lamp').points), Math.hypot(100, 145) / 100, 0.01);
});

test('it costs the same there and back, and no cable passes over another device', () => {
  const net = flat();
  for (const { id: a } of devices) {
    for (const { id: b } of devices) {
      near(net.cost(a, b), net.cost(b, a), 0.001);
      const { points } = net.route(a, b);
      for (const { id, point } of devices) if (id !== a && id !== b) assert(!points.some(p => p.x === point.x && p.y === point.y), `${a} ${b} over ${id}`);
      for (let i = 1; i < points.length; i++) assert(a === b || metres(points.slice(i - 1, i + 1)) >= 0.1);
    }
  }
});

test('a partition inside one room is a wall too', () => {
  // The slit from the right side is a partition of 10 cm that leaves an opening at the left.
  const room = { id: 'room', polygon: [[0, 0], [500, 0], [500, 200], [150, 200], [150, 210], [500, 210], [500, 400], [0, 400]].map(([x, y]) => ({ x, y })) };
  const inside = [at('up', 450, 5, 'room'), at('down', 450, 395, 'room')];
  const floor = routes.network({ rooms: [room], devices: inside }, { way: 'floor' }).route('up', 'down');
  assert.deepEqual(floor.passages, []);
  assert(floor.points.some(({ x }) => x < 150), 'round the end of the partition');
  const door = routes.network({ rooms: [room], devices: inside, doors: [{ point: { x: 400, y: 205 }, width: 80 }] }, { way: 'floor' }).route('up', 'down');
  assert.deepEqual(door.passages.map(({ isDoor }) => isDoor), [true]);
  const ceiling = routes.network({ rooms: [room], devices: inside }).route('up', 'down');
  assert.equal(ceiling.passages.length, 1);
  assert(metres(ceiling.points) < metres(floor.points));
});

test('walls that are not at right angles', () => {
  const turn = ({ x, y }) => ({ x: x * Math.cos(0.4) - y * Math.sin(0.4), y: x * Math.sin(0.4) + y * Math.cos(0.4) });
  const turned = routes.network({
    rooms: rooms.map(room => ({ ...room, polygon: room.polygon.map(turn).reverse() })), doors: doors.map(door => ({ ...door, point: turn(door.point) })),
    devices: devices.map(device => ({ ...device, point: turn(device.point) })),
  }, { way: 'floor' }), plain = flat({ way: 'floor' });
  for (const [a, b] of [['board', 'a'], ['board', 'c'], ['a', 'c']]) near(metres(turned.route(a, b).points), metres(plain.route(a, b).points), 0.02);
});

test('a room to be avoided is passed only when the way round is much longer', () => {
  // Three rooms in a row and a corridor along them: the middle one is a bathroom.
  const row = [box('1', 0, 0, 300, 200), box('bath', 310, 0, 500, 200, { avoid: true }), box('3', 510, 0, 800, 200), box('hall', 0, 210, 800, 330)];
  const ends = [at('a', 150, 5, '1'), at('b', 650, 5, '3')], through = passages => passages.some(({ point }) => point.x > 300 && point.x < 510 && point.y < 200);
  const plain = row.map(({ avoid, ...room }) => room);
  assert(through(routes.network({ rooms: plain, devices: ends }).route('a', 'b').passages));
  assert(!through(routes.network({ rooms: row, devices: ends }).route('a', 'b').passages));
  // Without the corridor there is no other way.
  assert(through(routes.network({ rooms: row.slice(0, 3), devices: ends }).route('a', 'b').passages));
  // The devices of the bathroom get the shortest way in it, and their box hangs outside.
  const wet = [at('w1', 400, 5, 'bath'), at('w2', 495, 100, 'bath')], board = at('board', 795, 270, 'hall');
  const net = routes.network({ rooms: row, devices: [board, ...wet] }), same = routes.network({ rooms: plain, devices: [board, ...wet] });
  assert.deepEqual(net.route('board', 'w1').points, same.route('board', 'w1').points);
  assert(!routes.isInside(routes.boxPlace(net, ['board'], ['w1', 'w2']).point, row[1].polygon));
  assert(routes.isInside(routes.boxPlace(same, ['board'], ['w1', 'w2']).point, row[1].polygon));
});

test('a cable needs no step where it can go straight, and does not run over other lamps', () => {
  const ends = [at('left', 5, 150, 'left'), at('right', 395, 150, 'left')], straight = routes.network({ rooms, devices: ends }).route('left', 'right').points;
  assert.deepEqual(straight.map(({ y }) => y), [150, 150]);
  const round = routes.network({ rooms, devices: ends, spots: [{ x: 200, y: 150 }] }).route('left', 'right').points;
  assert(round.slice(1, -1).some(({ y }) => Math.abs(y - 150) >= 10));
  const shortest = routes.network({ rooms, devices: ends, spots: [{ x: 200, y: 150 }] }, { along: 'straight' }).route('left', 'right').points;
  assert(shortest.length > 2, 'the shortest way does not run over a lamp either');
  const beside = [at('one', 100, 5, 'left'), at('two', 300, 5, 'left')], { points } = routes.network({ rooms, devices: beside }).route('one', 'two');
  assert.deepEqual(points.slice(1, -1), [{ x: 100, y: 25 }, { x: 300, y: 25 }], 'not close to the wall');
});

test('from one side of the flat to the other in one line', () => {
  const ends = [at('up', 130, 5, 'left'), at('down', 130, 425, 'hall')], { points } = routes.network({ rooms, devices: ends }).route('up', 'down');
  assert.deepEqual(points, [{ x: 130, y: 5 }, { x: 130, y: 425 }]);
  const corner = routes.network({ rooms, devices: [at('up', 27, 5, 'left'), at('down', 27, 425, 'hall')] }).route('up', 'down');
  assert(corner.passages[0].point.x >= 30);
});

test('on the floor the zones along the walls come before a way through the middle of the room', () => {
  const ends = [at('left', 5, 150, 'left'), at('right', 395, 150, 'left')], way = along => routes.network({ rooms, devices: ends }, { way: 'floor', along }).route('left', 'right').points;
  assert(way('walls').some(({ y }) => y === 35 || y === 265));
  // 2.2 m across the room, or 4 m round it.
  const wide = [at('top', 200, 5, 'left'), at('bottom', 200, 295, 'left')], across = routes.network({ rooms, devices: wide }, { way: 'floor' }).route('top', 'bottom').points;
  assert(across.some(({ x }) => x === 35 || x === 365), JSON.stringify(across));
  // The gap between the lanes of the hall is 0.5 m, so the cable does not go back to the end of the hall to change over.
  const hall = [at('up', 100, 315, 'hall'), at('down', 400, 425, 'hall')], { points } = routes.network({ rooms, devices: hall }, { way: 'floor' }).route('up', 'down');
  assert(points.every(({ x }) => x >= 100 && x <= 400), JSON.stringify(points));
  assert.deepEqual(way('straight').map(({ y }) => y), [150, 150]);
});

test('a device near a corner gets its cable at a right angle too', () => {
  for (const way of ['floor', 'ceiling']) {
    const { points } = routes.network({ rooms, devices: [at('edge', 385, 5, 'left'), at('far', 395, 200, 'left')] }, { way }).route('edge', 'far');
    for (let i = 1; i < points.length; i++) assert(Math.min(Math.abs(points[i].x - points[i - 1].x), Math.abs(points[i].y - points[i - 1].y)) < 0.5, `${way}: ${JSON.stringify(points)}`);
  }
});

test('a thin partition is drilled, round a thick wall the cable goes', () => {
  // The partition hangs from the upper wall and leaves an opening of 90 cm below. The way round is 1.2 m longer.
  const way = depth => {
    const room = { id: 'room', polygon: [[0, 0], [300, 0], [300, 210], [300 + depth, 210], [300 + depth, 0], [600 + depth, 0], [600 + depth, 300], [0, 300]].map(([x, y]) => ({ x, y })) };
    return routes.network({ rooms: [room], devices: [at('a', 5, 180, 'room'), at('b', 595 + depth, 180, 'room')] }).route('a', 'b').passages.length;
  };
  assert.deepEqual([way(8), way(40)], [1, 0]);
});

test('bends stay out of boards and boxes', () => {
  const plain = flat().route('board', 'a').points[1], block = [[-20, -20], [20, -20], [20, 20], [-20, 20]].map(([x, y]) => ({ x: plain.x + x, y: plain.y + y }));
  for (const p of flat({}, { blocks: [block] }).route('board', 'a').points.slice(1, -1)) assert(!routes.isInside(p, block));
});

test('the order of a chain is the shortest', () => {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const permutations = list => list.length < 2 ? [list] : list.flatMap((one, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [one, ...rest]));
  for (let round = 0; round < 10; round++) {
    const places = new Map(['start', 'p', 'q', 'r', 's', 't', 'u'].map(id => [id, { x: random() * 900, y: random() * 600 }]));
    const leg = (a, b) => Math.hypot(places.get(a).x - places.get(b).x, places.get(a).y - places.get(b).y), whole = ids => ids.reduce((sum, id, i) => sum + leg(i ? ids[i - 1] : 'start', id), 0);
    const ids = [...places.keys()].slice(1), found = routes.order('start', ids, leg);
    assert.deepEqual([...found].sort(), ids);
    near(whole(found), Math.min(...permutations(ids).map(whole)), 0.001);
  }
  // More devices than that: nearly the shortest.
  for (let round = 0; round < 12; round++) {
    const places = Array.from({ length: 8 }, () => ({ x: random() * 900, y: random() * 600 })), leg = (a, b) => Math.hypot(places[a].x - places[b].x, places[a].y - places[b].y);
    const whole = ids => ids.reduce((sum, id, i) => sum + leg(i ? ids[i - 1] : 0, id), 0), ids = [1, 2, 3, 4, 5, 6, 7];
    const found = whole(routes.order(0, ids, leg, 0)), best = whole(routes.order(0, ids, leg));
    assert(found <= best * 1.1 + 0.01, `${found} instead of ${best}`);
  }
  // Twenty sockets round a room, given in disorder: the way round is the shortest.
  const ring = Array.from({ length: 20 }, (_, i) => i), place = i => ({ x: 300 * Math.cos(i * 0.25), y: 300 * Math.sin(i * 0.25) });
  const leg = (a, b) => { const [p, q] = [a, b].map(id => place(id === 'start' ? -1 : id)); return Math.hypot(p.x - q.x, p.y - q.y); };
  assert.deepEqual(routes.order('start', ring.map(i => i * 7 % 20), leg), ring);
  assert.deepEqual([routes.order('start', [], leg), routes.order('start', [3], leg)], [[], [3]]);
});

test('a box hangs on a wall of its room, away from corners, windows and other boxes', () => {
  const net = flat(), ids = ['a', 'b', 'lamp'], first = routes.boxPlace(net, ['board'], ids);
  const isFree = ({ point }) => routes.isInside(point, rooms[0].polygon) && [point.x, 400 - point.x].filter(gap => gap > 6).every(gap => gap >= 30);
  assert(isFree(first), JSON.stringify(first));
  const second = routes.boxPlace(net, ['board'], ids, { taken: [first.point] });
  assert(Math.hypot(first.point.x - second.point.x, first.point.y - second.point.y) >= 25);
  assert(second.cost >= first.cost);
  const window = { point: { x: first.point.x, y: first.point.y < 150 ? -5 : 305 }, width: 120 }, third = routes.boxPlace(net, ['board'], ids, { openings: [window] });
  assert(Math.abs(third.point.x - window.point.x) > 60 || Math.abs(third.point.y - first.point.y) > 60);
  assert.equal(routes.boxPlace(net, ['board', 'b'], ['a']).source, 'b', 'from the nearest source');
  // A lamp just in front of a ledge of 50 cm: there is no place for a box between its corners.
  const ledge = { id: 'room', polygon: [[0, 0], [400, 0], [400, 300], [200, 300], [200, 250], [0, 250]].map(([x, y]) => ({ x, y })) };
  const { point } = routes.boxPlace(routes.network({ rooms: [ledge], devices: [at('lamp', 225, 275), at('board', 395, 275)] }), ['board'], ['lamp']);
  assert(Math.abs(point.x - 200) > 10, JSON.stringify(point));
});

test('needless points go', () => {
  const p = (x, y) => ({ x, y });
  assert.deepEqual(routes.straighten([p(0, 0), p(50, 0), p(100, 0), p(100, 5), p(100, 80)]), [p(0, 0), p(100, 0), p(100, 80)]);
  assert.deepEqual(routes.straighten([p(0, 0), p(4, 0), p(4, 50)]), [p(0, 0), p(4, 50)]);
  // Two devices that are almost opposite: straight on. If something is in the way, of two near points the one stays that keeps the cable off it.
  const steps = [p(0, 0), p(50, 0), p(50, 8), p(100, 8)], isAsFree = (was, now) => was.length < 4; // not straight on
  assert.deepEqual(routes.straighten(steps), [p(0, 0), p(100, 8)]);
  assert.deepEqual(routes.straighten(steps, undefined, { isAsFree }), [p(0, 0), p(50, 8), p(100, 8)]);
  assert.deepEqual(routes.straighten(steps, (a, p, b) => !(a.x === 0 && b.y === 8), { isAsFree }), [p(0, 0), p(50, 0), p(100, 8)]);
  // The one that leaves more room goes first. If it would touch something without either, neither goes, and another way is looked for.
  assert.deepEqual(routes.straighten(steps, undefined, { isAsFree: (was, now, least = 15) => was.length < 4 && (least < 15 || was[1].y === 8) }), [p(0, 0), p(50, 0), p(100, 8)]);
  assert.deepEqual(routes.straighten(steps, undefined, { isAsFree: (was, now, least = 15) => was.length < 4 && least < 5 }), [p(0, 0), p(50, 8), p(100, 8)]);
  assert.equal(routes.straighten(steps, undefined, { isAsFree: () => false }), null);
  assert.throws(() => flat({}, { devices: [at('out', 2000, 2000)] }), /"out" is not in a closed room/);
});

test('an opening up to the ceiling lets a cable pass, one with a lintel is drilled over, glass is not', () => {
  const ends = [at('l', 5, 150, 'left'), at('r', 795, 150, 'right')], hole = more => ({ point: { x: 405, y: 150 }, width: 120, ...more });
  const pass = more => routes.network({ rooms, devices: ends, ...more }).route('l', 'r').passages[0];
  assert.deepEqual([pass({ doors: [hole()] }).isDoor, pass({ doors: [hole()] }).point.y], [false, 150]);
  assert.deepEqual([pass({ doors: [hole({ isTall: true })] }).isDoor, pass({ doors: [hole({ isTall: true })] }).point.y], [true, 150]);
  assert(Math.abs(pass({ windows: [hole({ isTall: true })] }).point.y - 150) >= 70);
  // At the floor the cable goes under the window.
  const low = routes.network({ rooms: rooms.slice(0, 2), devices: ends, windows: [{ point: { x: 405, y: 150 }, width: 60, isTall: true }] }, { way: 'floor' }).route('l', 'r').passages[0];
  assert.deepEqual([low.isDoor, low.point.y], [false, 150]);
});

test('a column in the middle of a room is passed round, a free-standing partition is drilled', () => {
  const ends = [at('l', 5, 150, 'left'), at('r', 395, 150, 'left')], rect = (x1, y1, x2, y2) => box('', x1, y1, x2, y2).polygon;
  const column = rect(180, 130, 220, 170), way = (island, more = {}, options) => routes.network({ rooms: [{ ...rooms[0], islands: [island] }], devices: ends, ...more }, options).route('l', 'r');
  for (const options of [{}, { way: 'floor' }, { along: 'straight' }]) {
    const { points, passages } = way(column, { solids: [column] }, options);
    assert.deepEqual(passages, []);
    for (let i = 1; i < points.length; i++) for (let t = 0; t <= 1; t += 0.02) {
      const p = { x: points[i - 1].x + (points[i].x - points[i - 1].x) * t, y: points[i - 1].y + (points[i].y - points[i - 1].y) * t };
      assert(!routes.isInside(p, column), JSON.stringify(points));
    }
  }
  near(metres(way(column, { solids: [column] }).points), 3.9 + 2 * 0.45, 0.01, 'close round it');
  assert.equal(way(rect(196, 50, 204, 250)).passages.length, 1);
  // One that stands 10 cm from the wall blocks the lane there.
  const near10 = rect(180, 10, 220, 60), beside = routes.network({ rooms: [{ ...rooms[0], islands: [near10] }], solids: [near10], devices: [at('l', 100, 5, 'left'), at('r', 300, 5, 'left')] }).route('l', 'r');
  assert(beside.points.some(({ y }) => y >= 85 - 0.1), JSON.stringify(beside.points));
  // A casing of 10 cm at the wall belongs to the outline of the room, and it is not drilled either.
  const cased = { id: 'left', polygon: [[0, 0], [400, 0], [400, 100], [390, 100], [390, 200], [400, 200], [400, 300], [0, 300]].map(([x, y]) => ({ x, y })) };
  const [hole] = routes.network({ rooms: [cased, rooms[1]], solids: [rect(390, 100, 400, 200)], devices: [ends[0], at('c', 795, 150, 'right')] }).route('l', 'c').passages;
  assert(hole.depth === 10 && (hole.point.y < 100 || hole.point.y > 200), JSON.stringify(hole));
});

test('a hole keeps away from the corners on both sides of the wall', () => {
  const shifted = [rooms[0], box('right', 410, 100, 800, 400)], ends = [at('l', 5, 125, 'left'), at('r', 795, 125, 'right')];
  const [hole] = routes.network({ rooms: shifted, devices: ends }).route('l', 'r').passages;
  assert(hole.point.y >= 130 && hole.point.y <= 270, JSON.stringify(hole));
  // They share only half a metre of the wall: the hole is in the middle of it.
  const [middle] = routes.network({ rooms: [rooms[0], box('right', 410, 250, 800, 500)], devices: [ends[0], at('r', 795, 300, 'right')] }).route('l', 'r').passages;
  assert.equal(middle.point.y, 275);
});

test('a doorway near the corner of both rooms is used', () => {
  const shifted = [rooms[0], box('right', 410, 200, 800, 500)], ends = [at('l', 5, 150, 'left'), at('r', 795, 350, 'right')];
  const { passages } = routes.network({ rooms: shifted, devices: ends, doors: [{ point: { x: 405, y: 250 }, width: 80 }] }, { way: 'floor' }).route('l', 'r');
  assert.deepEqual(passages.map(({ isDoor }) => isDoor), [true]);
  assert(passages[0].point.y >= 225 && passages[0].point.y <= 275);
});

test('the shortest cable from a device in the wall does not cut the corner of a column', () => {
  const column = box('', 50, 50, 90, 90).polygon, from = { x: 5, y: 30 }, to = { x: 300, y: 295 };
  const { points } = routes.network({ rooms: [{ ...rooms[0], islands: [column] }], solids: [column], devices: [at('from', from.x, from.y, 'left'), at('to', to.x, to.y, 'left')] }, { along: 'straight' }).route('from', 'to');
  points.slice(1).forEach((q, i) => {
    for (let t = 0; t <= 1; t += 0.002) assert(!routes.isInside({ x: points[i].x + (q.x - points[i].x) * t, y: points[i].y + (q.y - points[i].y) * t }, column), JSON.stringify(points));
  });
});

test('in a wide opening a cable keeps to one side', () => {
  const ends = [at('up', 200, 5, 'left'), at('down', 200, 425, 'hall')], { passages: [{ point }] } = routes.network({ rooms, devices: ends, doors: [{ point: { x: 200, y: 305 }, width: 240 }] }, { way: 'floor' }).route('up', 'down');
  const gap = 120 - Math.abs(point.x - 200);
  assert(gap >= 15 && gap <= 45, `${gap} cm from the side`);
});

test('a cable in the lane goes round a lamp in it, unless it leads there', () => {
  const lamp = [at('one', 100, 5, 'left'), at('lamp', 200, 150, 'left')], cost = spots => routes.network({ rooms, devices: lamp, spots }).cost('one', 'lamp');
  assert.equal(cost([{ x: 200, y: 150 }]), cost([]), 'the lamp at its end does not count');
  const ends = [at('one', 100, 5, 'left'), at('two', 300, 5, 'left'), at('spot', 200, 25, 'left')], net = routes.network({ rooms, devices: ends, spots: [{ x: 200, y: 25 }] });
  assert.deepEqual(net.route('one', 'two').points, [[100, 5], [100, 25], [185, 25], [185, 40], [215, 40], [215, 25], [300, 25], [300, 5]].map(([x, y]) => ({ x, y })));
  // A row of lamps in the lane is passed in one line, not step by step.
  const row = [150, 200, 250].map(x => ({ x, y: 25 }));
  assert.equal(routes.network({ rooms, devices: ends.slice(0, 2), spots: row }).route('one', 'two').points.length, 8);
  assert.deepEqual(net.route('one', 'spot').points.at(-2), { x: 100, y: 25 });
  assert.throws(() => routes.network({ rooms: rooms.slice(0, 1), devices: [at('far', 445, 150)] }), /"far" is not in a closed room/);
});

const plan = (scheme, to, more = {}, devices = more.devices) => {
  const nets = new Map(), net = isUp => nets.get(isUp) || nets.set(isUp, routes.network({ rooms, doors, devices }, { way: isUp ? 'ceiling' : 'floor' })).get(isUp);
  return routes.plan({ from: 'board', to, scheme }, { net, ...more, addBox: point => { devices.push({ id: 'box', point }); nets.clear(); return 'box'; } });
};
const pairs = legs => legs.map(({ from, to }) => `${from} ${to}`);

test('a crossover switch stands between two two-way switches', () => {
  const place = [at('board', 5, 370, 'hall'), at('end', 70, 5, 'left'), at('end 2', 200, 5, 'left'), at('cross', 330, 5, 'left'), at('lamp', 70, 100, 'left'), at('socket', 270, 295, 'left')];
  const to = ['end', 'end 2', 'cross', 'lamp'], more = () => ({ devices: [...place], groups: [{ switches: to.slice(0, 3), lamps: ['lamp'] }], isCross: id => id === 'cross' });
  assert.deepEqual(pairs(plan('star', to, more())).slice(0, 3).map(pair => pair.replace(' 2', '')), ['board end', 'end cross', 'cross end']);
  const legs = pairs(plan('chain', [...to, 'socket'], more()));
  assert.equal(legs.length, 5);
  assert(legs.some(pair => /^end( 2)? cross$/.test(pair)) && legs.some(pair => /^cross end/.test(pair)), legs.join());
  assert(!legs.some(pair => /cross socket|socket cross/.test(pair)), legs.join());
  // The same when the crossover switch is the nearest one to the board.
  const near = more();
  near.devices = near.devices.map(device => ({ ...device, id: { end: 'cross', cross: 'end' }[device.id] || device.id }));
  assert(!pairs(plan('chain', to, near)).includes('board cross'));
});

test('every cable lies on the floor or on the ceiling, as its own devices need it', () => {
  const place = [at('board', 5, 370, 'hall'), at('switch', 70, 5, 'left'), at('lamp', 100, 150, 'left'), at('socket', 270, 295, 'left'), at('far', 795, 100, 'right')];
  const more = () => ({ devices: [...place], groups: [{ switches: ['switch'], lamps: ['lamp'] }], isUp: ids => ids.some(id => ['lamp', 'box'].includes(id)) }), to = ['switch', 'lamp', 'socket', 'far'];
  const up = scheme => Object.fromEntries(plan(scheme, to, more()).map(({ from, to, isUp }) => [`${from} ${to}`, isUp]));
  assert.deepEqual(up('star'), { 'board switch': true, 'switch lamp': true, 'board socket': false, 'board far': false });
  assert(Object.values(up('chain')).every(Boolean));
  const boxes = up('boxes');
  assert.deepEqual([boxes['board box'], boxes['box lamp'], boxes['box switch'], boxes['box socket']], [true, true, true, true]);
  assert.equal(boxes['board far'] ?? !boxes['box far'], false, 'a single device in a room has no box');
  assert.deepEqual(plan('boxes', ['far'], { ...more(), groups: [] }).map(({ from, to, isUp }) => [from, to, isUp]), [['board', 'far', false]]);
  assert(plan('star', to, { ...more(), isEnd: () => false }).every(({ isUp }) => isUp), 'from a socket all of it is one cable');
  // A box on the way ends one cable and begins the next.
  const through = { ...more(), isEnd: id => ['board', 'socket'].includes(id) }, legs = plan('chain', ['socket', 'switch', 'lamp'], through);
  assert.deepEqual(legs.map(({ from, to, isUp }) => [from, to, isUp]), [['board', 'socket', false], ['socket', 'switch', true], ['switch', 'lamp', true]]);
});

test('a room without a way to it is named', () => {
  const lost = [at('board', 5, 370, 'hall'), at('a', 100, 5, 'left'), at('x', 2100, 100, 'far')];
  const net = routes.network({ rooms: [...rooms, box('far', 2000, 0, 2300, 200)], devices: lost });
  for (const scheme of ['star', 'chain', 'boxes']) assert.throws(() => routes.plan({ from: 'board', to: ['a', 'x'], scheme }, { net: () => net }), /no way from "board" to "x"/);
});

// Two rooms side by side with a wall of 10 cm between them, and a device at the far end of each.
const pair = [box('one', 0, 0, 400, 300), box('two', 410, 0, 810, 300)], farEnds = [at('from', 5, 150, 'one'), at('to', 805, 150, 'two')];
const parallel = points => points.slice(1).every((p, i) => Math.min(Math.abs(p.x - points[i].x), Math.abs(p.y - points[i].y)) < 0.5);

test('a cable does not go through a column that stands before a wall', () => {
  const column = box('', 380, 50, 390, 250).polygon, walls = [box('one', 0, 0, 400, 300, { islands: [column] }), pair[1]];
  const { points } = routes.network({ rooms: walls, devices: farEnds, solids: [column] }).route('from', 'to');
  for (let i = 1; i < points.length; i++) {
    for (let t = 0; t <= 1; t += 0.01) assert(!routes.isInside({ x: points[i - 1].x + t * (points[i].x - points[i - 1].x), y: points[i - 1].y + t * (points[i].y - points[i - 1].y) }, column), JSON.stringify(points));
  }
});

test('a door in a partition is no door in the wall behind it', () => {
  const partition = box('', 376, 50, 386, 250).polygon, walls = [box('one', 0, 0, 400, 300, { islands: [partition] }), pair[1]];
  const { passages } = routes.network({ rooms: walls, devices: farEnds, doors: [{ point: { x: 381, y: 150 }, width: 80 }] }, { way: 'floor' }).route('from', 'to');
  assert.deepEqual(passages.filter(({ point }) => point.x > 400).map(({ isDoor }) => isDoor), [false]);
});

test('a wall of 100 cm keeps its openings', () => {
  const walls = [pair[0], box('two', 500, 0, 900, 300)], ends = [farEnds[0], at('to', 895, 150, 'two')];
  const { passages: [over] } = routes.network({ rooms: walls, devices: ends, windows: [{ point: { x: 450, y: 150 }, width: 160, isTall: true }] }).route('from', 'to');
  assert(Math.abs(over.point.y - 150) >= 90, `through the glass at ${over.point.y}`);
  const { passages: [through] } = routes.network({ rooms: walls, devices: ends, doors: [{ point: { x: 450, y: 150 }, width: 80 }] }, { way: 'floor' }).route('from', 'to');
  assert.equal(through.isDoor, true);
});

test('glass and a low lintel up to the ceiling let no cable pass, open or drilled', () => {
  const door = { point: { x: 405, y: 150 }, width: 80, isTall: true }, passage = more => routes.network({ rooms: pair, devices: farEnds, doors: [{ ...door, ...more }] }).route('from', 'to').passages[0];
  assert.equal(passage({}).isDoor, true);
  const beside = passage({ isShut: true });
  assert(!beside.isDoor && Math.abs(beside.point.y - 150) >= 50);
});

test('between lamps in the middle of a room a cable bends at a right angle and goes round a third lamp', () => {
  const lamps = [at('a', 100, 100), at('b', 140, 140), at('c', 170, 200), at('d', 200, 200), at('e', 230, 200)], net = routes.network({ rooms: [pair[0]], devices: lamps, spots: lamps.map(({ point }) => point) });
  const { points } = net.route('a', 'b');
  assert(parallel(points), JSON.stringify(points));
  near(metres(points), 0.8, 0.01);
  const round = net.route('c', 'e').points;
  assert(parallel(round) && round.slice(1).every((p, i) => Math.abs(p.y - 200) >= 14.5 || Math.max(p.x, round[i].x) <= 185 || Math.min(p.x, round[i].x) >= 215), JSON.stringify(round));
  assert(metres(round) < 1);
});

test('on the floor a cable goes round a room of 3 m, and across a corridor', () => {
  const across = deep => routes.network({ rooms: [box('room', 0, 0, 1000, deep)], devices: [at('a', 500, 5), at('b', 500, deep - 5)] }, { way: 'floor' }).route('a', 'b').points;
  assert(across(300).length > 2 && across(140).length === 2);
});

test('through a short common wall the hole is in the middle', () => {
  const { passages: [{ point }] } = routes.network({ rooms: [pair[0], box('two', 410, 260, 810, 560)], devices: [farEnds[0], at('to', 805, 410, 'two')] }).route('from', 'to');
  near(point.y, 280, 0.5);
});

test('a box keeps its distance from a corner, and hangs in no room to be avoided', () => {
  const sockets = [at('from', 5, 150), at('a', 40, 7), at('b', 80, 7)], place = more => routes.boxPlace(routes.network({ rooms: [box('room', 0, 0, 360, 300, more)], devices: sockets }), ['from'], ['a', 'b']);
  const { point } = place();
  assert(Math.max(Math.min(point.x, 360 - point.x), Math.min(point.y, 300 - point.y)) >= 30, JSON.stringify(point));
  assert.equal(place({ avoid: true }), null);
});

test('with boxes all switches of a lamp meet at one box near it, whatever is named first', () => {
  const devices = [at('board', 5, 150, 'one'), at('A', 70, 5, 'one'), at('B', 680, 5, 'two'), at('lamp', 650, 100, 'two')];
  for (const switches of [['A', 'B'], ['B', 'A']]) {
    const all = [...devices], legs = routes.plan({ from: 'board', to: ['A', 'B', 'lamp'], scheme: 'boxes' }, {
      net: () => routes.network({ rooms: pair, devices: all }), groups: [{ switches, lamps: ['lamp'] }], addBox(point) { all.push({ id: 'box', point }); return 'box'; }
    });
    assert.deepEqual(legs.map(({ from, to }) => `${from} ${to}`).sort(), ['board box', 'box A', 'box B', 'box lamp']);
    assert(all.at(-1).point.x > 405);
  }
  // Without a place for a box they are joined to each other.
  const net = routes.network({ rooms: pair.map(room => ({ ...room, avoid: true })), devices }), legs = routes.plan({ from: 'board', to: ['A', 'B', 'lamp'], scheme: 'boxes' }, {
    net: () => net, groups: [{ switches: ['B', 'A'], lamps: ['lamp'] }]
  });
  assert.deepEqual(legs.map(({ from, to }) => `${from} ${to}`), ['board A', 'A B', 'B lamp']);
});

test('no bend is left out where the cable would touch a column without it', () => {
  const column = box('', 380, 151, 395, 210).polygon, net = routes.network({ rooms: [box('left', 0, 0, 400, 300, { islands: [column] }), rooms[1]], solids: [column], devices: [at('a', 365, 158, 'left'), at('b', 500, 150, 'right')] }, { way: 'floor' });
  const { points } = net.route('a', 'b');
  points.slice(1).forEach((q, i) => { const p = points[i]; assert(Math.hypot(q.x - p.x, q.y - p.y) >= 10); for (let t = 0; t <= 1; t += 0.01) assert(!routes.isInside({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }, column), JSON.stringify(points)); });
});

test('a cable does not cut a column at a wall either, and a device on it is reached', () => {
  const column = box('', 210, 0, 250, 30).polygon, room = { id: 'left', polygon: [[0, 0], [210, 0], [210, 30], [250, 30], [250, 0], [500, 0], [500, 300], [0, 300]].map(([x, y]) => ({ x, y })) };
  const devices = [at('a', 7, 180), at('b', 280, 7), at('on it', 230, 33), at('in it', 230, 25)];
  for (const way of ['floor', 'ceiling']) for (const along of ['walls', 'straight']) {
    const net = routes.network({ rooms: [room], solids: [column], devices }, { way, along }), { points } = net.route('a', 'b');
    points.slice(1).forEach((q, i) => { const p = points[i]; for (let t = 0; t <= 1; t += 0.01) assert(!routes.isInside({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }, column), JSON.stringify(points)); });
    for (const id of ['on it', 'in it']) assert(net.route('a', id).points.length > 1);
    if (along === 'straight') assert.equal(net.route('a', 'in it').points.length, 2, 'the side that the device sits in is no obstacle');
  }
});

test('a floor socket beside the lane and two staggered lamps need no detour', () => {
  const room = box('room', 0, 0, 700, 400), lamps = [at('a', 250, 200), at('b', 450, 212)];
  near(metres(routes.network({ rooms: [room], devices: [at('a', 140, 7), at('b', 300, 30)] }, { way: 'floor' }).route('a', 'b').points), 1.85);
  near(metres(routes.network({ rooms: [room], devices: lamps, spots: lamps.map(({ point }) => point) }).route('a', 'b').points), 2.12, 0.01);
});

test('a doorway with a column before it is passed beside the column, in the zone', () => {
  for (const [width, ...places] of [[200, [62, 78], [222, 238]], [220, [35, 75], [225, 265]], [200, [45, 85], [215, 255]]]) {
    const columns = places.map(([from, to]) => box('', 375, from, 395, to).polygon);
    const net = routes.network({ rooms: [box('left', 0, 0, 400, 300, { islands: columns }), rooms[1]], solids: columns, doors: [{ point: { x: 405, y: 150 }, width }], devices: [at('a', 5, 150, 'left'), at('b', 795, 150, 'right')] }, { way: 'floor' });
    const { passages: [{ isDoor, point: { y } }, ...others] } = net.route('a', 'b'), gap = width / 2 - Math.abs(y - 150);
    assert(isDoor && !others.length && gap >= 15 && gap <= 45, `${gap} cm from the side`);
  }
});

test('a stretch that is almost in line with a device moves over to it and stays parallel to the walls', () => {
  const p = (x, y) => ({ x, y }), way = [p(0, 0), p(30, 0), p(30, 9), p(90, 9), p(90, 200), p(120, 200)], back = list => [...list].reverse(), straight = [p(0, 0), p(90, 0), p(90, 200), p(120, 200)];
  assert.deepEqual(routes.straighten(way), straight);
  assert.deepEqual(routes.straighten(back(way)), back(straight), 'from the other end too');
  // A stretch to the doorway or through it does not move.
  const kept = routes.straighten(way, undefined, { fixed: new Set([way[3]]) });
  assert(kept.includes(way[3]), JSON.stringify(kept));
  // Of two stretches that could move, the one that makes the cable shorter. Never along the wall at the device itself.
  const both = [p(0, 0), p(0, 100), p(50, 100), p(50, 109), p(150, 109), p(150, 20)], short = [p(0, 0), p(0, 100), p(150, 100), p(150, 20)];
  assert.deepEqual([routes.straighten(both), routes.straighten(back(both))], [short, back(short)]);
  assert.deepEqual(routes.straighten([p(0, 0), p(0, 6), p(60, 6), p(60, 80)]), [p(0, 0), p(60, 6), p(60, 80)]);
  // Straight on only between stretches that lead the same way.
  assert.deepEqual(routes.straighten([p(0, 0), p(50, 0), p(50, 8), p(0, 8)]), [p(0, 0), p(50, 8), p(0, 8)]);
  assert.deepEqual(routes.straighten([p(0, 0), p(50, 0), p(50, 8), p(120, 60)]), [p(0, 0), p(50, 8), p(120, 60)]);
  // The point before a wall moves along the line of its passage, so the cable still goes through at a right angle.
  const door = [p(0, 0), p(0, 30), p(9, 30), p(9, 50), p(89, 50), p(89, 200)], beyond = [p(0, 0), p(0, 200), p(7, 200), p(87, 200), p(87, 400)];
  assert.deepEqual(routes.straighten(door, undefined, { fixed: new Set(door.slice(3, 5)) }), [p(0, 0), p(0, 50), p(89, 50), p(89, 200)]);
  assert.deepEqual(routes.straighten(beyond, undefined, { fixed: new Set(beyond.slice(2, 4)) }), [p(0, 0), p(0, 200), p(87, 200), p(87, 400)]);

  // A narrow room. The lane at its end runs 9 cm beside the line of the first two sockets, the other two are 4 cm out of line.
  const room = box('hall', 0, 0, 124, 350), at4 = [at('board', 124, 250), at('low', 7, 306), at('high', 7, 28), at('opposite', 117, 32)], net = more => routes.network({ rooms: [room], devices: at4, ...more }, { way: 'floor' });
  const isLevel = points => points.slice(1).every((q, i) => Math.min(Math.abs(q.x - points[i].x), Math.abs(q.y - points[i].y)) < 0.01);
  const low = net().route('board', 'low').points;
  assert(isLevel(low), JSON.stringify(low));
  near(metres(low), 1.73);
  assert.deepEqual(net().route('high', 'opposite').points, [at4[2].point, at4[3].point]);
  // Not on to a column or a lamp that the cable kept off.
  const beside = polygon => net({ rooms: [{ ...room, islands: [polygon] }], solids: [polygon] }).route('board', 'low').points, touched = box('', 55, 300, 65, 312).polygon;
  const isThrough = (points, [a, , c]) => points.slice(1).some((q, i) => Array.from({ length: 101 }, (_, k) => p(points[i].x + (q.x - points[i].x) * k / 100, points[i].y + (q.y - points[i].y) * k / 100)).some(({ x, y }) => x > a.x && x < c.x && y > a.y && y < c.y));
  assert(isThrough(low, touched) && !isThrough(beside(touched), touched));
  const spot = { x: 60, y: 296 }, past = spots => net({ spots }).route('board', 'low').points;
  const off = points => Math.min(...points.slice(1).flatMap((q, i) => Array.from({ length: 101 }, (_, k) => Math.hypot(points[i].x + (q.x - points[i].x) * k / 100 - spot.x, points[i].y + (q.y - points[i].y) * k / 100 - spot.y))));
  near(off(past([])), 10, 0.1);
  assert(off(past([spot])) >= 14.9, `${off(past([spot]))} cm from a free box`);
});

test('moving a stretch over brings the cable to nothing that it kept off', () => {
  const p = ([x, y]) => ({ x, y }), way = (kind, polygon, a, b, more, islands = []) => routes.network({ rooms: [{ id: 'room', polygon: polygon.map(p), islands }], devices: [{ id: 'a', point: p(a) }, { id: 'b', point: p(b) }], ...more }, { way: kind }).route('a', 'b').points;
  const along = points => points.slice(1).flatMap((q, i) => Array.from({ length: 401 }, (_, k) => ({ x: points[i].x + (q.x - points[i].x) * k / 400, y: points[i].y + (q.y - points[i].y) * k / 400 })));
  const plain = [[0, 0], [400, 0], [400, 350], [0, 350]];
  // The end of a partition: a cable cuts no corner of a wall.
  const partition = [[0, 0], [400, 0], [400, 100], [330, 100], [330, 50], [320, 50], [320, 350], [0, 350]], round = along(way('floor', partition, [7, 44], [393, 53]));
  assert(round.every(q => routes.isInside(q, partition.map(p))) && Math.min(...round.map(({ x, y }) => Math.hypot(x - 325, y - 50))) >= 14.9, 'past a partition');
  const close = partition.map(([x, y]) => [x, y === 50 ? 38 : y]); // the lane leads past its end already, 3 cm from it
  assert(along(way('floor', close, [7, 44], [393, 44])).every(q => routes.isInside(q, close.map(p))), 'close to a partition');
  // Another board on the same wall.
  const board = box('', 330, 0, 390, 20).polygon;
  assert(along(way('ceiling', plain, [7, 17], [393, 125], { blocks: [board] })).every(q => !routes.isInside(q, board)), 'past a board');
  // A lamp near the wall, between two sockets that are almost opposite.
  const off = along(way('ceiling', [[0, 0], [450, 0], [450, 350], [0, 350]], [7, 34], [443, 43], { spots: [p([380, 49])] })).map(({ x, y }) => Math.hypot(x - 380, y - 49));
  assert(Math.min(...off) >= 14.9, `${Math.min(...off)} cm from a lamp`);
  // A ledge of 9 cm in the wall: two steps of 9 cm would lead out of the zone.
  const ledge = way('floor', [[0, 0], [200, 0], [200, 9], [400, 9], [400, 350], [0, 350]], [7, 110], [393, 53]);
  assert(along(ledge).every(({ x, y }) => x < 50 || y - (x > 200 ? 9 : 0) <= 50.1 || x > 360), JSON.stringify(ledge));
  const column = box('', 160, 55, 200, 95).polygon;
  assert(along(way('floor', plain, [7, 44], [393, 125], { solids: [column] }, [column])).every(({ x, y }) => x < 160 || x > 200 || y <= 40.1), 'past a column');
  // The board at the end of the cable is no obstacle: it leaves that further on along the wall, parallel to it, and no other way through
  // a lamp is looked for.
  const own = box('', 170, 0, 230, 20).polygon, hall = [[0, 0], [400, 0], [400, 160], [0, 160]], short = [[200, 10], [239, 25], [375, 25], [375, 80], [393, 80]].map(p);
  assert.deepEqual(way('ceiling', hall, [200, 10], [393, 80], { blocks: [own], spots: [p([200, 80])] }), short);
  assert.deepEqual(way('ceiling', hall, [393, 80], [200, 10], { blocks: [own] }), [...short].reverse());
  // A junction box on the wall of the board, wherever it hangs: the same way past it, not round the room and not through the lamp.
  for (const x of [255, 265, 300, 340]) {
    const beside = { blocks: [own, box('', x, 0, x + 30, 15).polygon], spots: [p([200, 80])] };
    assert.deepEqual(way('ceiling', hall, [200, 10], [393, 80], beside), short, `box at ${x}`);
    assert.deepEqual(way('ceiling', hall, [393, 80], [200, 10], beside), [...short].reverse(), `back, box at ${x}`);
  }
  // From one board to another on the same wall: out of both in the same manner.
  assert.deepEqual(way('ceiling', hall, [70, 10], [330, 10], { blocks: [box('', 40, 0, 100, 20).polygon, box('', 300, 0, 360, 20).polygon] }), [[70, 10], [109, 25], [291, 25], [330, 10]].map(p));
  // A box right beside the board, also one almost as deep as the lane: never through it.
  for (const deep of [12, 20, 24]) {
    const close = box('', 233, 0, 263, deep).polygon;
    assert(along(way('ceiling', hall, [200, 10], [393, 80], { blocks: [own, close] })).every(q => !routes.isInside(q, close)), `through a box of ${deep} cm`);
  }
  assert.deepEqual(way('ceiling', hall, [200, 10], [393, 80], { blocks: [own, box('', 235, 0, 265, 20).polygon], spots: [p([200, 80])] }), short);
  // No room for the bend between two boards at a corner: there is still an answer.
  assert.equal(way('ceiling', [[0, 0], [90, 0], [90, 300], [0, 300]], [40, 10], [84, 25], { blocks: [box('', 20, 0, 60, 20).polygon, box('', 78, 15, 90, 35).polygon] }).length, 2);
  // A point before a wall stays, also beside a board.
  const wall = [[0, 0], [0, 5], [60, 5], [60, 90]].map(p), further = () => p([30, 5]);
  assert.deepEqual(routes.straighten(wall, undefined, { further })[1], p([30, 5]));
  assert(!routes.straighten(wall, undefined, { further, fixed: new Set([wall[1], wall[2]]) })?.some(({ x }) => x === 30));
  // Past a ledge of 7 cm there is a little less than 15 cm of room: still that way, and not round the whole room.
  const wide = [[0, 0], [546, 0], [546, 422], [179, 422], [179, 429], [0, 429]], low = box('', 462, 407, 520, 427).polygon;
  near(metres(way('ceiling', wide, [7, 56], [491, 417], { blocks: [low] })), 8.33, 0.05);
});

test('through a doorway a cable goes at a right angle, and beside the usual place only if it has to', () => {
  const left = box('left', 0, 0, 400, 300, { islands: [box('', 340, 180, 370, 220).polygon] });
  const { points, passages: [{ point }] } = routes.network({ rooms: [left, rooms[1]], doors: [{ point: { x: 405, y: 74 }, width: 90 }], devices: [at('a', 200, 7, 'left'), at('b', 610, 7, 'right')] }, { way: 'floor' }).route('a', 'b');
  near(point.y, 49, 0.01);
  const i = points.findIndex(({ x }) => x > 405);
  assert.deepEqual([points[i - 1].y, points[i].y].map(Math.round), [49, 49]);
  // The points on both sides of the wall stay, whatever is near to them.
  const way = [[0, 0], [100, 0], [100, 9], [200, 9], [200, 0], [300, 0]].map(([x, y]) => ({ x, y })), kept = routes.straighten(way, undefined, { fixed: new Set(way.slice(2, 4)) });
  assert(way.slice(2, 4).every(p => kept.includes(p)) && kept.length === 4, JSON.stringify(kept));
  assert.equal(routes.straighten(way, undefined, { fixed: new Set(way) }), null);
});

test('a straight cable is seen from the device itself, not from the wall behind or before it', () => {
  const column = box('', 300, 0, 340, 100).polygon, room = { id: 'left', polygon: [[0, 0], [300, 0], [300, 100], [340, 100], [340, 0], [400, 0], [400, 400], [0, 400]].map(([x, y]) => ({ x, y })) };
  const { points } = routes.network({ rooms: [room], solids: [column], devices: [at('a', 7, 310), at('b', 393, 65)] }, { along: 'straight' }).route('a', 'b');
  points.slice(1).forEach((q, i) => { const p = points[i]; for (let t = 0; t <= 1; t += 0.005) assert(!routes.isInside({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }, column), JSON.stringify(points)); });
  // This column is lower than the line between the devices, and would be in the way only right at the wall.
  const low = box('', 200, 0, 240, 25).polygon, open = { id: 'left', polygon: [[0, 0], [200, 0], [200, 25], [240, 25], [240, 0], [500, 0], [500, 400], [0, 400]].map(([x, y]) => ({ x, y })) };
  assert.equal(routes.network({ rooms: [open], solids: [low], devices: [at('a', 155, 7), at('b', 493, 168)] }, { along: 'straight' }).route('a', 'b').points.length, 2);
  // From a device in the wall it is in the way sooner than from the place before the wall.
  const sunk = routes.network({ rooms: [open], solids: [low], devices: [at('a', 180, -5), at('b', 290, 136)] }, { along: 'straight' }).route('a', 'b').points;
  sunk.slice(1).forEach((q, i) => { const p = sunk[i]; for (let t = 0; t <= 1; t += 0.005) assert(!routes.isInside({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }, low), JSON.stringify(sunk)); });
});

test('a bend keeps 10 cm from the outline of a box, where its cables begin', () => {
  const lamp = at('lamp', 450, 212), free = at('box', 250, 200), net = routes.network({ rooms: [box('room', 0, 0, 700, 400)], blocks: [box('', 242.5, 192.5, 257.5, 207.5).polygon], devices: [free, lamp], spots: [free.point, lamp.point] });
  const { points } = net.route('box', 'lamp');
  assert.deepEqual(points.map(({ x, y }) => [x, y].map(Math.round)), [[250, 200], [450, 200], [450, 212]]);
  // Between two boxes that are almost in one line, there is no such corner: the cable steps aside in the middle.
  const two = [at('one', 200, 250), at('two', 500, 265)], { points: step } = routes.network({ rooms: [box('room', 0, 0, 700, 500)], blocks: two.map(({ point: { x, y } }) => box('', x - 7.5, y - 7.5, x + 7.5, y + 7.5).polygon), devices: two, spots: two.map(({ point }) => point) }).route('one', 'two');
  assert.deepEqual(step.map(({ x, y }) => [x, y].map(Math.round)), [[200, 250], [350, 250], [350, 265], [500, 265]]);
  // A deep board reaches almost to the lane, also where a column stands beside it.
  for (const columns of [[], [box('', 250, 1, 270, 22).polygon]]) {
    const board = routes.network({ rooms: [box('room', 0, 0, 700, 400, { islands: columns })], solids: columns, blocks: [box('', 170, 0, 230, 20).polygon], devices: [at('board', 200, 10), at('a', 500, 5), at('b', 200, 393)] });
    for (const id of ['a', 'b']) {
      const { x, y } = board.route('board', id).points[1];
      assert(Math.hypot(Math.max(170 - x, x - 230, 0), y - 20) >= 10, `${id}: ${x}, ${y}`);
    }
  }
});

test('two staggered lamps are joined over one bend, whatever hangs in the lane is not in the way', () => {
  const lamps = [at('a', 250, 120), at('b', 450, 132)], net = routes.network({ rooms: [box('room', 0, 0, 700, 400)], devices: lamps, spots: lamps.map(({ point }) => point) });
  near(metres(net.route('a', 'b').points), 2.12, 0.01);
  // Less than 10 cm is no reason for a bend.
  const almost = [at('a', 150, 200), at('b', 450, 206)];
  assert.equal(routes.network({ rooms: [box('room', 0, 0, 600, 400)], devices: almost, spots: almost.map(({ point }) => point) }).route('a', 'b').points.length, 2);
  // One bend can serve two pairs. Other lamps leave no place for the bends on the other side.
  const row = [at('a', 350, 90), at('b', 550, 102), at('c', 150, 102), at('d', 540, 80), at('e', 160, 80)], shared = routes.network({ rooms: [box('room', 0, 0, 700, 400)], devices: row.slice(0, 3), spots: row.map(({ point }) => point) });
  for (const id of ['b', 'c']) assert(shared.route('a', id).cost < 300, `${id}: the lamps that it joins are not in its way`);
  // A cable that only passes them there keeps its distance.
  const line = [at('a', 100, 100), at('b', 300, 112), at('c', 500, 100)], { points } = routes.network({ rooms: [box('room', 0, 0, 700, 400)], devices: line, spots: line.map(({ point }) => point) }).route('a', 'c');
  points.slice(1).forEach((q, i) => { const p = points[i]; for (let t = 0; t <= 1; t += 0.01) assert(Math.hypot(p.x + (q.x - p.x) * t - 300, p.y + (q.y - p.y) * t - 112) >= 14.4, JSON.stringify(points)); });
});

test('a chain over boxes takes the floor or the ceiling for each of its cables', () => {
  const rooms = [box('left', 0, 0, 400, 150), box('right', 410, 0, 700, 150)], doors = [{ point: { x: 405, y: 75 }, width: 110, isTall: true, isShut: true }]; // glass up to the ceiling
  const chain = (devices, ...to) => {
    const net = [false, true].map(isUp => routes.network({ rooms, doors, devices }, { way: isUp ? 'ceiling' : 'floor' }));
    const groups = to.includes('high lamp') ? [{ switches: ['socket'], lamps: ['high lamp'] }] : [];
    return routes.plan({ from: 'board', to, scheme: 'chain' }, { groups, net: isUp => net[Number(isUp)], isUp: ids => ids.some(id => id.startsWith('high')), isEnd: id => !id.startsWith('socket') }).map(({ from, to, isUp }) => `${from} ${isUp ? 'over' : 'under'} ${to}`);
  };
  const board = at('board', 60, 5, 'left');
  assert.deepEqual(chain([board, at('high', 150, 145, 'left'), at('low 1', 330, 5, 'left'), at('low 2', 600, 5, 'right')], 'high', 'low 1', 'low 2'), ['board over high', 'high over low 1', 'low 1 under low 2']);
  assert.deepEqual(chain([board, at('low', 600, 5, 'right'), at('high', 530, 145, 'right')], 'low', 'high'), ['board under low', 'low over high']);
  assert.deepEqual(chain([board, at('socket', 500, 5, 'right'), at('low', 600, 5, 'right'), at('high lamp', 550, 75, 'right')], 'socket', 'low', 'high lamp'), ['board under low', 'low over socket', 'socket over high lamp'], 'a switch lies as its lamp needs it');
  // In one room the high box is best in the middle: each cable then goes up to it only once.
  const one = [box('left', 0, 0, 600, 400)], high = id => id === 'high', rise = (id, isUp) => { const height = { board: 120, high: 240 }[id] || 30; return isUp ? 270 - height : height; };
  const devices = [at('board', 100, 5), at('a', 300, 7), at('high', 595, 100), at('b', 593, 235)], nets = [false, true].map(isUp => routes.network({ rooms: one, devices }, { way: isUp ? 'ceiling' : 'floor' }));
  assert.deepEqual(routes.plan({ from: 'board', to: ['a', 'high', 'b'], scheme: 'chain' }, { net: isUp => nets[Number(isUp)], isUp: ids => ids.some(high), isEnd: id => id === 'board' || high(id), rise }).map(({ to, isUp }) => `${isUp ? 'over' : 'under'} ${to}`), ['over a', 'over high', 'over b']);
  // The high box comes last, or its cable would take the socket to the ceiling, and nothing leads through the glass there.
  assert.deepEqual(chain([board, at('socket', 480, 7, 'right'), at('high', 550, 145, 'right'), at('low', 690, 145, 'right')], 'socket', 'high', 'low'), ['board under socket', 'socket under low', 'low over high']);
  const net = [false, true].map(isUp => routes.network({ rooms, doors, devices: [board, at('one', 7, 75, 'left'), at('cross', 320, 7, 'left'), at('two', 693, 75, 'right'), at('lamp', 600, 75, 'right'), at('box', 100, 145, 'left')] }, { way: isUp ? 'ceiling' : 'floor' }));
  assert.throws(() => routes.plan({ from: 'board', to: ['one', 'cross', 'two', 'lamp', 'box'], scheme: 'chain' }, { net: isUp => net[Number(isUp)], groups: [{ switches: ['one', 'cross', 'two'], lamps: ['lamp'] }], isUp: ids => ids.includes('lamp'), isEnd: id => id === 'board' || id === 'box', isCross: id => id === 'cross' }), /There is no way/);
  assert.throws(() => chain([board, at('socket', 330, 5, 'left'), at('high', 530, 145, 'right')], 'socket', 'high'), /There is no way/);
});

test('a common wall of 18 cm is drilled in the middle', () => {
  const net = routes.network({ rooms: [rooms[0], box('low', 410, 282, 810, 582)], devices: [at('a', 5, 150, 'left'), at('b', 805, 432, 'low')] });
  near(net.route('a', 'b').passages[0].point.y, 291, 0.01);
});

test('floor sockets in the middle of a room are joined at right angles, and a lamp between two others is passed at 15 cm', () => {
  const room = box('room', 0, 0, 700, 600), floor = routes.network({ rooms: [room], devices: [at('a', 250, 300), at('b', 280, 330)] }, { way: 'floor' }).route('a', 'b').points;
  assert.equal(floor.length, 3);
  near(metres(floor), 0.6);
  const lamps = [at('a', 250, 300), at('b', 450, 320), at('c', 350, 310)], { points } = routes.network({ rooms: [room], devices: lamps, spots: lamps.map(({ point }) => point) }).route('a', 'b');
  points.slice(1).forEach((q, i) => { const p = points[i]; assert(Math.abs(p.x - q.x) < 0.5 || Math.abs(p.y - q.y) < 0.5); for (let t = 0; t <= 1; t += 0.01) assert(Math.hypot(p.x + (q.x - p.x) * t - 350, p.y + (q.y - p.y) * t - 310) >= 14.4); });
});

const riser = (x, y, size, across, room = 'left') => ({ polygon: box('', x - size / 2, y - size / 2, x + size / 2, y + size / 2).polygon, room, across });
const gapOf = (points, { polygon }) => Math.min(...points.slice(1).map((q, i) => routes.gapTo(polygon, points[i], q)));
const xy = points => points.map(({ x, y }) => [x, y].map(value => Math.round(value * 10) / 10));

test('the distance between a cable and a riser', () => {
  const { polygon } = riser(100, 100, 20, 0), p = (x, y) => ({ x, y });
  for (const [ends, gap] of [[[p(100, 100)], 0], [[p(130, 100)], 20], [[p(113, 114)], 5], [[p(0, 100), p(200, 100)], 0], [[p(95, 100), p(105, 100)], 0], [[p(0, 117), p(200, 117)], 7], [[p(85, 130), p(85, 120)], Math.hypot(5, 10)]]) {
    near(routes.gapTo(polygon, ...ends), gap, 1e-9, JSON.stringify(ends));
  }
  // A stretch is cut at the faces of walls. What lies in a wall belongs to the nearest room.
  const outlines = rooms.map(room => room.polygon), parts = (...ends) => routes.partsOf(outlines, ...ends).map(({ ends, room, isInWall }) => [rooms[outlines.indexOf(room)].id, isInWall, xy(ends)]);
  assert.deepEqual(parts(p(350, 50), p(450, 50)), [['left', false, [[350, 50], [400, 50]]], ['left', true, [[400, 50], [410, 50]]], ['right', false, [[410, 50], [450, 50]]]], 'through the wall');
  for (const [x, room] of [[399.6, 'left'], [400, 'left'], [404, 'left'], [406, 'right'], [410.4, 'right']]) assert.deepEqual(parts(p(x, 50), p(x, 250)), [[room, true, [[x, 50], [x, 250]]]], `in the wall at ${x}`);
  for (const [x, room] of [[399, 'left'], [411, 'right']]) assert.deepEqual(parts(p(x, 50), p(x, 250)).map(part => part.slice(0, 2)), [[room, false]], `before the wall at ${x}`);
  assert.deepEqual(parts(p(50, 50)), [['left', false, [[50, 50], [50, 50]]]], 'one point');
});

test('a cable goes round a riser in its lane, as near as the norm allows', () => {
  const round = (pipe, options) => flat(options, { pipes: [pipe] }).route('a', 'b').points;
  assert.deepEqual(xy(round(riser(200, 15, 8, 10))), [[100, 5], [100, 25], [185, 25], [185, 35], [215, 35], [215, 25], [300, 25], [300, 5]]);
  assert.deepEqual(xy(round(riser(200, 15, 30, 0))), [[100, 5], [100, 25], [179, 25], [179, 36], [221, 36], [221, 25], [300, 25], [300, 5]], 'an air duct is passed at 5 cm');
  for (const way of ['ceiling', 'floor']) for (const along of ['walls', 'straight']) {
    const free = flat({ way, along }).route('a', 'b').points;
    assert.deepEqual(round(riser(200, 100, 8, 10), { way, along }), free, 'far from the lane');
    for (const [size, deep, across] of [[8, 5, 10], [8, 15, 10], [8, 30, 10], [8, 45, 10], [15, 20, 5], [20, 30, 5], [40, 20, 5], [30, 15, 0]]) {
      const pipe = riser(200, deep, size, across), points = round(pipe, { way, along }), text = `${way} ${along} ${size} cm at ${deep}: ${JSON.stringify(xy(points))}`;
      assert(gapOf(points, pipe) >= Math.max(across, 5) - 0.1, text);
      assert(metres(points) <= metres(free) + 1, text);
      if (along === 'walls') for (let i = 1; i < points.length; i++) assert(Math.min(Math.abs(points[i].x - points[i - 1].x), Math.abs(points[i].y - points[i - 1].y)) < 0.5, text);
    }
  }
});

test('a shaft in a corner takes one more bend, and two risers side by side are passed together', () => {
  const ends = [at('one', 5, 150, 'left'), at('two', 150, 5, 'left')], shaft = riser(25, 25, 50, 5);
  for (const way of ['ceiling', 'floor']) {
    const { points } = routes.network({ rooms, devices: ends, pipes: [shaft] }, { way }).route('one', 'two');
    assert(gapOf(points, shaft) >= 4.9 && points.length <= 7 && metres(points) < 3.3, `${way} ${JSON.stringify(xy(points))}`);
  }
  const pair = [riser(190, 12, 8, 10), riser(215, 12, 15, 5)], { points } = flat({}, { pipes: pair }).route('a', 'b');
  assert(pair.every(pipe => gapOf(points, pipe) >= pipe.across - 0.1), JSON.stringify(xy(points)));
  assert(metres(points) < metres(flat().route('a', 'b').points) + 0.5);
});

test('a hole in a wall keeps away from a riser, on whichever side it stands', () => {
  for (const along of ['walls', 'straight']) {
    const free = flat({ along }).route('b', 'c'), [{ point }] = free.passages;
    for (const [x, room] of [[point.x - 30, 'left'], [point.x + 30, 'right'], [point.x - 12, 'left'], [point.x + 12, 'right']]) {
      const pipe = riser(x, point.y, 8, 10, room), { points, passages } = flat({ along }, { pipes: [pipe] }).route('b', 'c');
      assert.equal(passages.length, 1);
      assert(gapOf(points, pipe) >= 9.9 && metres(points) < metres(free.points) + 0.6, `${along} ${x} ${JSON.stringify(xy(points))}`);
    }
  }
});

test('a device right beside a riser still gets its cable, and that does not go through the riser', () => {
  for (const way of ['ceiling', 'floor']) {
    const pipe = riser(112, 10, 8, 10), { points } = flat({ way }, { pipes: [pipe] }).route('a', 'b');
    assert(gapOf(points, pipe) > 0.1 && metres(points) < metres(flat({ way }).route('a', 'b').points) + 1, `${way} ${JSON.stringify(xy(points))}`);
  }
  // A corridor that a duct closes from wall to wall: through the duct, or there would be no cable at all.
  const closed = { polygon: box('', 380, 310, 420, 430).polygon, room: 'hall', across: 0 }, ends = [at('one', 100, 315, 'hall'), at('two', 700, 315, 'hall')];
  assert.equal(gapOf(routes.network({ rooms: rooms.slice(2), devices: ends, pipes: [closed] }).route('one', 'two').points, closed), 0);
});

test('a stretch is not moved over to where a riser is too near', () => {
  const room = box('left', 0, 0, 450, 350), find = (way, a, b, pipes) => routes.network({ rooms: [room], devices: [at('a', ...a, 'left'), at('b', ...b, 'left')], pipes }, { way }).route('a', 'b').points;
  for (const [way, a, b, pipe] of [['ceiling', [7, 20], [443, 34], riser(380, 10, 8, 10)], ['ceiling', [7, 17], [443, 125], riser(380, 10, 8, 10)], ['ceiling', [7, 44], [443, 53], riser(225, 60, 8, 10)], ['floor', [7, 44], [443, 53], riser(380, 60, 8, 10)]]) {
    const points = find(way, a, b, [pipe]), text = `${way} ${a} ${b} ${JSON.stringify(xy(points))}`;
    assert(gapOf(find(way, a, b, []), pipe) < 9, `without the riser it is moved over: ${text}`);
    assert(gapOf(points, pipe) >= 9.9 && points.length <= 6, text);
  }
});

test('beside a riser a hole may be nearer to a corner, where the vertical zone begins', () => {
  const rooms = [box('left', 0, 0, 300, 81), box('right', 310, 0, 600, 81)], devices = [at('a', 100, 7, 'left'), at('b', 500, 74, 'right')];
  const find = (pipes, way = 'ceiling') => { const { points, passages: [{ point }] } = routes.network({ rooms, devices, pipes }, { way }).route('a', 'b'); return { corner: Math.min(point.y, 81 - point.y), gap: pipes.length && gapOf(points, pipes[0]) }; };
  near(find([]).corner, 40.5, 0.5);
  for (const way of ['ceiling', 'floor']) for (const [x, room] of [[321, 'right'], [289, 'left']]) {
    const { corner, gap } = find([riser(x, 40.5, 8, 10, room)], way);
    assert(gap >= 9.9 && corner >= 10 && corner < 30, `${way}, ${room}: ${corner} cm from the corner, ${gap} from the riser`);
  }
  assert(find([riser(321, 40.5, 44, 10, 'right')]).corner >= 10, 'nearer to the corner there is no hole, not even for a big riser');
});

test('a cramped room: near a riser if there is no other way, but not through it', () => {
  // Two big risers leave 7 cm between them, and the socket is behind them.
  const narrow = [box('one', 5, 5, 244, 133), box('two', 254, 5, 382, 133)], big = [box('', 289, 15, 336, 61), box('', 343, 21, 381, 64)].map(({ polygon }) => ({ polygon, across: 5 }));
  for (const way of ['ceiling', 'floor']) for (const along of ['walls', 'straight']) {
    const { points } = routes.network({ rooms: narrow, doors: [{ point: { x: 249, y: 77 }, width: 80 }], devices: [at('a', 237, 58, 'one'), at('b', 361, 12, 'two')], pipes: big }, { way, along }).route('a', 'b');
    assert(big.every(pipe => gapOf(points, pipe) > 0.1), `${way} ${along} ${JSON.stringify(xy(points))}`);
  }
  // A stretch that is moved over, because two points are too near to each other, may come close to a box, but not to a riser.
  const three = [box('one', 5, 5, 312, 248), box('two', 322, 5, 407, 248), box('three', 417, 5, 499, 248)], pipe = { polygon: box('', 455, 72, 493, 83).polygon, across: 5 };
  const { points } = routes.network({ rooms: three, doors: [[317, 154], [412, 92]].map(([x, y]) => ({ point: { x, y }, width: 80 })), devices: [at('a', 215, 12, 'one'), at('b', 453, 12, 'three')], pipes: [pipe] }, { way: 'floor', along: 'straight' }).route('a', 'b');
  assert(gapOf(points, pipe) >= 5, JSON.stringify(xy(points)));
});

test('a box hangs where its cables do not run down along a riser', () => {
  const net = flat(), ids = ['a', 'b', 'lamp'], { point } = routes.boxPlace(net, ['board'], ids), pipe = { ...riser(point.x, point.y < 150 ? 15 : 285, 8, 10), beside: 40 };
  const other = routes.boxPlace(net, ['board'], ids, { pipes: [pipe] }).point;
  assert(routes.gapTo(pipe.polygon, point) < 40 && routes.gapTo(pipe.polygon, other) >= 40, JSON.stringify(other));
  assert.deepEqual(routes.boxPlace(net, ['board'], ids, { pipes: [{ ...pipe, room: 'right' }] }).point, point, 'one behind the wall does not count');
  const devices = [at('board', 5, 370, 'hall'), at('a', 100, 5, 'left'), at('b', 300, 5, 'left')], boxes = [];
  for (const pipes of [[], [pipe]]) {
    plan('boxes', ['a', 'b'], { devices: [...devices], pipes });
    const all = [...devices];
    plan('boxes', ['a', 'b'], { devices: all, pipes });
    boxes.push(all.at(-1).point);
  }
  assert(routes.gapTo(pipe.polygon, boxes[1]) >= 40, 'plan() passes the risers on');
  // A duct for air may be as near as the cable itself passes it, but a box does not hang in it.
  const duct = { polygon: box('', point.x - 20, point.y < 150 ? 0 : 285, point.x + 20, point.y < 150 ? 15 : 300).polygon, across: 0, beside: 0 };
  for (const room of ['left', undefined]) assert(routes.gapTo(duct.polygon, routes.boxPlace(net, ['board'], ids, { pipes: [{ ...duct, room }] }).point) >= 5, `a duct in ${room}`);
  // In the wall it is measured from the face, where the box goes in.
  const inWall = { polygon: box('', point.x - 20, point.y < 150 ? -31 : 301, point.x + 20, point.y < 150 ? -1 : 331).polygon, across: 0, beside: 0 };
  assert(Math.abs(routes.boxPlace(net, ['board'], ids, { pipes: [inWall] }).point.x - point.x) >= 20, 'a duct 1 cm behind the face of the wall');
  const before = { ...duct, polygon: box('', point.x - 20, point.y < 150 ? 7 : 263, point.x + 20, point.y < 150 ? 37 : 293).polygon };
  assert(Math.abs(routes.boxPlace(net, ['board'], ids, { pipes: [before] }).point.x - point.x) >= 20, 'nobody gets to a box behind a duct');
});

test('a riser behind a wall does not count, one in the wall does', () => {
  // The box sits 8 cm deep in the wall between two rooms, so a riser on the other side of it stands nearer than the norm allows.
  const deep = [at('box', 408, 150, 'left'), at('a', 100, 5, 'left')], pipe = { ...riser(416, 150, 8, 10), room: 'right' };
  const cost = pipes => flat({}, { devices: deep, pipes }).cost('box', 'a');
  near(cost([pipe]), cost([]), 1e-9);
  for (const room of ['left', undefined]) assert(cost([{ ...pipe, room }]) > cost([]) + 1900, `room ${room}`);
});
