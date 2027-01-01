// Made-up flats, always the same ones. Whatever the plan looks like, every cable has to keep to the rules of docs/ELECTRICAL.md.
// For more of them: node --test tests/cable-routes-random.test.mjs with FLATS=200 and another SEED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const routes = createRequire(import.meta.url)('../files/js/v2/cable-routes.js');
let seed = Number(process.env.SEED) || 7;
const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 2 ** 31, between = (a, b) => a + random() * (b - a), upTo = n => Math.floor(random() * (n + 1));
const rect = (x1, y1, x2, y2) => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map(([x, y]) => ({ x, y })), gap = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

function flat() {
  const ends = (count, longest) => Array.from({ length: count }, () => between(90, longest)).reduce((all, size) => [...all, all.at(-1) + size], [0]);
  const xs = ends(1 + upTo(3), 500), ys = ends(1 + upTo(2), 400), rooms = [], doors = [], devices = [], solids = [], pipes = [];
  const add = (kind, room, point) => { if (devices.every(other => gap(other.point, point) >= 25)) devices.push({ id: `${kind} ${devices.length}`, point, room }); };
  for (let r = 1; r < ys.length; r++) for (let c = 1; c < xs.length; c++) {
    const [x1, y1, x2, y2] = [xs[c - 1] + 5, ys[r - 1] + 5, xs[c] - 5, ys[r] - 5], id = `${r}.${c}`, islands = [];
    if (x2 - x1 > 300 && y2 - y1 > 250 && random() < 0.5) {
      const [w, h] = [between(8, 60), between(8, 60)], side = random() < 0.4 ? between(5, 40) : 90, [x, y] = [side < 90 && random() < 0.5 ? x1 + side : between(x1 + 90, x2 - side - w), between(y1 + 90, y2 - 90 - h)]; // some stand close to a wall
      islands.push(rect(x, y, x + w, y + h));
      if (random() < 0.6) solids.push(islands[0]);
    }
    rooms.push({ id, polygon: rect(x1, y1, x2, y2), avoid: random() < 0.15, islands });
    if (c > 1 && y2 - y1 > 95) doors.push({ point: { x: xs[c - 1], y: between(y1 + 45, y2 - 45) }, width: 80, isTall: random() < 0.2 });
    if (r > 1 && x2 - x1 > 95) doors.push({ point: { x: between(x1 + 45, x2 - 45), y: ys[r - 1] }, width: 80, isTall: random() < 0.2 });
    for (let k = upTo(4); k--;) {
      const [x, y] = [between(x1 + 10, x2 - 10), between(y1 + 10, y2 - 10)];
      add('socket', id, [{ x, y: y1 + 7 }, { x: x2 - 7, y }, { x, y: y2 - 7 }, { x: x1 + 7, y }][upTo(3)]);
    }
    for (let k = x2 - x1 > 70 && y2 - y1 > 70 ? upTo(2) : 0; k--;) {
      const p = { x: between(x1 + 30, x2 - 30), y: between(y1 + 30, y2 - 30) };
      if (!islands.some(([a, , b]) => p.x > a.x - 15 && p.x < b.x + 15 && p.y > a.y - 15 && p.y < b.y + 15)) add('lamp', id, p);
    }
  }
  // Risers at the walls and in the corners, each with enough room round it: one between a door and a socket is a case for the electrician.
  for (const { id, polygon: [a, , b], islands } of rooms) for (let k = upTo(2); k--;) {
    const [w, h] = random() < 0.6 ? [8, 8] : [between(10, 50), between(10, 50)], off = between(0, 12), [x, y] = [between(a.x + off, b.x - w - off), between(a.y + off, b.y - h - off)];
    const [left, top] = [[x, a.y + off], [b.x - w - off, y], [x, b.y - h - off], [a.x + off, y], [a.x + off, a.y + off], [b.x - w - off, b.y - h - off]][upTo(5)], polygon = rect(left, top, left + w, top + h);
    const isFar = (other, least) => polygon.every((p, i) => routes.gapTo(other, p, polygon[(i + 1) % 4]) >= least) && routes.gapTo(polygon, other[0]) >= least;
    if (Math.min(b.x - a.x - w, b.y - a.y - h) < 70 || ![...pipes.filter(({ room }) => room === id).map(pipe => pipe.polygon), ...islands].every(other => isFar(other, 30))) continue;
    if (devices.some(({ point, room }) => room === id && routes.gapTo(polygon, point) < 30) || doors.some(({ point }) => routes.gapTo(polygon, point) < 75)) continue;
    pipes.push({ polygon, room: id, ...(w === 8 ? { across: 10, beside: 40 } : w < 30 ? { across: 5, beside: 10 } : { across: 0, beside: 0 }) }); // gas, water, a duct for air
  }
  // And some in the walls, which belong to no room.
  for (const { id, polygon: [a, , b] } of rooms) {
    const polygon = rect(a.x - 9, (a.y + b.y) / 2 - 4, a.x - 1, (a.y + b.y) / 2 + 4);
    if (!id.endsWith('.1') && devices.every(({ point }) => routes.gapTo(polygon, point) >= 30) && doors.every(({ point }) => routes.gapTo(polygon, point) >= 75)) pipes.push({ polygon, across: 10, beside: 40 });
  }
  return { rooms, doors, devices, solids, pipes };
}

test('every device gets a cable that stays in the rooms, without a loop', () => {
  let cables = 0, stretches = 0, slanted = 0, risers = 0;
  for (let count = Number(process.env.FLATS) || 6; count;) {
    const start = seed, { rooms, doors, devices, solids, pipes } = flat(), isLamp = id => id.startsWith('lamp'), from = devices.find(({ id }) => !isLamp(id));
    const others = devices.filter(device => device !== from), needsCeiling = id => /^(lamp|box)/.test(id), first = others.find(({ id }) => !isLamp(id)), lamps = others.filter(({ id }) => isLamp(id)).map(({ id }) => id);
    if (!first) continue;
    count--;
    for (const scheme of ['star', 'chain', 'boxes']) for (const way of ['floor', 'ceiling']) for (const along of ['walls', 'straight']) {
      const all = [...devices], nets = new Map(), where = `SEED=${start} ${scheme} ${way} ${along}`;
      const net = isUp => nets.get(isUp) || nets.set(isUp, routes.network({ rooms, doors, devices: all, solids, pipes, spots: isUp ? devices.filter(({ id }) => isLamp(id)).map(({ point }) => point) : [] }, { way: isUp ? 'ceiling' : 'floor', along })).get(isUp);
      const legs = routes.plan({ from: from.id, to: others.map(({ id }) => id), scheme }, {
        net, groups: lamps.length ? [{ switches: [first.id], lamps }] : [], isUp: ids => way === 'ceiling' || ids.some(needsCeiling), openings: doors, pipes,
        addBox(point) {
          assert(doors.every(door => gap(door.point, point) >= 40), `${where}: a box over a door`);
          assert(pipes.every(pipe => pipe.room && !routes.isInside(point, rooms.find(({ id }) => id === pipe.room).polygon) || routes.gapTo(pipe.polygon, point) >= Math.max(pipe.beside, 5)), `${where}: a box at a riser`);
          all.push({ id: `box ${all.length}`, point });
          nets.clear();
          return all.at(-1).id;
        }
      });
      const placeOf = id => all.find(device => device.id === id).point, fed = new Set([from.id]);
      for (const { from: a, to: b, points: bends, passages, isUp } of legs) {
        const text = `${where}: ${a} → ${b}`, points = [placeOf(a), ...bends, placeOf(b)];
        cables++;
        assert(fed.has(a) && !fed.has(b), `${text}: a loop, or from nowhere`);
        fed.add(b);
        assert(isUp || way === 'floor' && ![a, b].some(needsCeiling), text);
        for (const { point, isDoor } of passages) {
          const i = points.findIndex((q, i) => i && gap(points[i - 1], point) + gap(point, q) < gap(points[i - 1], q) + 0.01), [p, q] = [points[i - 1], points[i]];
          assert(i > 0 && Math.min(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) < 0.03 * gap(p, q), `${text}: not at a right angle through the wall at ${point.x}, ${point.y}`);
          assert(isUp || !isDoor || doors.some(door => gap(door.point, point) <= door.width / 2 - 14.9), `${text}: too near to the side of a doorway`);
        }
        assert(passages.every(({ point }) => !solids.some(column => routes.isInside(point, column))), `${text}: through a column`);
        for (const { polygon, across } of pipes) {
          risers++;
          assert(points.slice(1).every((q, i) => routes.gapTo(polygon, points[i], q) >= Math.max(across, 5) - 0.1), `${text}: too near to the riser at ${polygon[0].x}, ${polygon[0].y}`);
        }
        points.slice(1).forEach((q, i) => {
          const p = points[i], length = gap(p, q);
          if (along === 'walls') {
            stretches++;
            if (Math.min(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) > Math.max(0.6, 0.05 * length)) slanted++;
          }
          assert(points.length < 4 || length > 9.99 || i === 0 || i === points.length - 2, `${text}: points too near`);
          if (!isUp && along === 'walls') assert(Math.min(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) < 11, `${text}: slanted on the floor`);
          for (let t = 0; t <= length; t += 3) {
            const s = { x: p.x + (q.x - p.x) * t / length, y: p.y + (q.y - p.y) * t / length };
            assert(!solids.some(column => routes.isInside(s, column)), `${text}: a stretch through a column at ${s.x}, ${s.y}`);
            assert(rooms.some(({ polygon, islands }) => routes.isInside(s, polygon) && !islands.some(island => routes.isInside(s, island))) ||
              passages.some(({ point, depth }) => gap(point, s) <= depth / 2 + 11) || [points[0], points.at(-1)].some(end => gap(end, s) < 12), `${text}: outside of the rooms at ${s.x}, ${s.y}`);
          }
        });
      }
      assert.equal(fed.size, all.length, `${where}: a device without a cable`);
    }
  }
  assert(cables > 100 && risers > 100);
  assert(slanted <= 0.02 * stretches, `${slanted} of ${stretches} stretches are slanted`);
});
