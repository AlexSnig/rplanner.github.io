// What the list of things to buy takes from the drawing: cables that leave the board and what meets in a junction box.
// The counting itself is tested without a browser in tests/board-parts.test.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call } = editor;
after(editor.close);
await editor.openPage();
await editor.addRoom(200, 200, 900, 700);

const place = async (name, x, y) => (await call('add_items', { items: [{ name, ...at(x, y) }] })).ids[0];
const post = async (...where) => {
  const id = await place(...where);
  return (await call('list_objects', { collection: 'items' })).objects.find(item => item.id === id).posts[0].id;
};
const cable = async (type, ...path) => (await call('connect', { type, path: path.map(id => ({ id })) })).created.cables_socket;

test('connectors, holes and tags follow the cables of the plan', async () => {
  const symbol = await place('electric_shield_internal', 215, 300), box = await place('electric_box_wall', 500, 215), lamp = await place('bra', 700, 215);
  const twoKeys = await post('light_switch_double', 300, 215), near = await post('socket', 885, 300), far = await post('socket', 885, 500);
  const light = [...await cable('wire_3_15', symbol, box), ...await cable('wire_3_15', box, twoKeys), ...await cable('wire_3_15', box, lamp)];
  const sockets = [...await cable('wire_3_25', symbol, box, near), ...await cable('wire_3_25', symbol, far)];

  const { board } = await call('set_board', { name: 'ЩО-1', item: symbol, places: 12 });
  const { devices } = await call('set_board_devices', { board, devices: [
    { key: 'rcd', kind: 'rcd', poles: '2', current: 40, leakage: 30, rcd_type: 'A' },
    { from: 'rcd', kind: 'breaker', poles: '1', current: 10, curve: 'B' }, { from: 'rcd', kind: 'breaker', poles: '1', current: 16, curve: 'C' },
  ] });
  await call('set_board_lines', { board, lines: [{ name: 'Світло', device: devices[1], cables: light }, { name: 'Розетки', device: devices[2], cables: sockets }] });

  const { connectors, bars, combs, blanks } = await call('get_board_parts', { board });
  assert.deepEqual(connectors.map(({ wago, count, lines }) => [wago, count, lines]), [
    ['221-412', 3, { 2: 3 }], // the cable to the near socket goes on in the box: three cores, two ends
    ['221-413', 5, { 1: 5 }], // the feed, the switch and the lamp: three cores and two keys
  ]);
  // Three cables leave the board: one of the light and two of the sockets. One more hole is for the feed.
  assert.deepEqual(bars.map(({ kind, conductors }) => [kind, conductors]), [['N', 4], ['PE', 4]]);
  assert.deepEqual([combs[0].pieces, blanks], [[{ modules: 2, fed_by: 'QD1' }], 12 - 2 - 1 - 1]);

  // A dimmer has one output, although the core lets it have any number of light groups.
  const dimmer = await post('light_dimmer', 400, 215);
  await call('set_board_lines', { board, lines: [{ id: (await call('get_boards')).boards[0].lines[0].id, cables: [...light, ...await cable('wire_3_15', box, dimmer)] }] });
  assert.deepEqual((await call('get_board_parts', { board })).connectors.map(({ wago, count }) => [wago, count]), [['221-412', 3], ['221-413', 3], ['221-415', 3]]);
  assert.deepEqual((await call('get_board_diagram', { board, set: 'labels' })).sheets, ['Наліпки', 'Перелік ліній', 'Бирки кабелів']);
});
