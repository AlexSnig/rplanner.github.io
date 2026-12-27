// A small plan of version 3 for the tests and for smoke-test.mjs. Nothing in it comes from a real project.
//   rooms: {<key>: {name, items: [names]}}, lines: [{name, note, laying, cable, room, to: [names], comments, chain}]

const SIZE = 400; // rooms stand in a row
const PROTECTED = [
  { kind: 'breaker', poles: '2', current: 40, curve: 'C' }, { kind: 'afdd', poles: '2', current: 40 },
  { kind: 'rcd', poles: '2', current: 40, leakage: 30 }, { kind: 'breaker', poles: '1', current: 16, curve: 'C' },
];

export function samplePlan({ rooms = {}, lines = [] }) {
  const plan = { v: 3, rooms2: {}, items: {}, cables_socket: {}, comments: {}, boards: {} };
  let count = 0;
  const put = (name, room) => {
    const id = `item${++count}`, left = Object.keys(rooms).indexOf(room) * SIZE;
    plan.items[id] = { id, name, id_room: room, pc: { x: left + 50 + count, y: 100 }, width: 10, height: 10, rotated: false };
    return id;
  };
  const say = (text, item) => { const id = `comment${++count}`; plan.comments[id] = { id, text, id_item: item, p: plan.items[item].pc }; };

  Object.entries(rooms).forEach(([id, { name = '', items = [] }], i) => {
    const [a, b] = [i * SIZE, (i + 1) * SIZE];
    plan.rooms2[id] = { id, name: 'none', zones: [{ name: name || 'none' }], polygon: [{ x: a, y: 0 }, { x: b, y: 0 }, { x: b, y: SIZE }, { x: a, y: SIZE }] };
    for (const item of items) put(item, id);
  });

  const devices = [], records = lines.map(({ name = '', note, laying, cable = 'wire_3_25', room, to = [], comments = [], chain = PROTECTED }, i) => {
    let from = null;
    for (const device of chain) {
      devices.push({ ...device, id: `device${++count}`, from });
      from = `device${count}`;
    }
    if (note && from) devices.at(-1).note = note;
    const ends = [].concat(room ?? []).flatMap(place => to.map(item => put(item, place)));
    if (comments.length) for (const text of comments) say(text, ends[0]);
    const vertexes = ends.map(id => ({ id, type: 'multi', point: plan.items[id].pc }));
    if (cable) plan.cables_socket[`cable${i + 1}`] = { id: `cable${i + 1}`, type: cable, length: 5, vertexes, items: {}, matrix: vertexes.map(() => vertexes.map(() => null)) };
    return { id: `line${i + 1}`, number: i + 1, name, laying, device: from, cables: cable ? [`cable${i + 1}`] : [] };
  });
  if (lines.length) plan.boards.board = { id: 'board', name: 'ЩО', devices, lines: records };
  return plan;
}
