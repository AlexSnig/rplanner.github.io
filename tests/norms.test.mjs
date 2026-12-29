// The norms, the check of a saved plan and the client of TypeSafe. Jev is replaced by given answers, so nothing leaves the computer.
// That a saved plan gets the same remarks as the editor is tested in mcp/tests/norms.test.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSituation, checkTexts, drawnRemarks, judge, planRequests } from '../tools/norms/checker.mjs';
import { loadNorms, synonyms } from '../tools/norms/index-search.mjs';
import { samplePlan } from '../tools/norms/sample-plan.mjs';
import { openPlan } from '../tools/norms/saved-plan.mjs';
import { typesafeClient } from '../tools/norms/typesafe-client.mjs';

const norms = loadNorms();
const breaker = (fields = {}) => ({ kind: 'breaker', poles: '1', current: 16, curve: 'B', ...fields });
const rcd = (fields = {}) => ({ kind: 'rcd', poles: '2', current: 40, leakage: 30, ...fields });
const afdd = { kind: 'afdd', poles: '2', current: 40 };

// Answers of Jev by the name of a question: {'line1.stove': 0.9}. Everything else is a clear "no".
const jev = (given = {}) => async ({ questions, subjects = new Map() }) => ({
  model: 'test', tokens: 100, dollars: 0,
  answers: Object.fromEntries(Object.entries(questions).map(([key, { type, criteria }]) => {
    const [subject, question] = key.split('.'), answer = given[question ? `${subjects.get(subject) ?? subject}.${question}` : key];
    return [key, type === 'choice' ? { type, choice: answer ?? Object.keys(criteria)[0] } : { type, noul: answer ?? 0.05 }];
  })),
});
const remarksOf = async (plan, answers) => (await checkTexts(openPlan(samplePlan(plan)), jev(answers))).remarks;
const rules = remarks => remarks.map(({ level, rule }) => `${level}:${rule}`);
const drawn = plan => rules(openPlan(samplePlan(plan)).findings);

test('every clause of the norms is complete', () => {
  assert.deepEqual(Object.keys(norms.documents).sort(), ['dbn_2_2_15_2019', 'dbn_2_5_23_2025', 'napb_2014', 'pue_2026']);
  const seen = new Set();
  for (const { doc, clause, section, page, pdf_page, kind, topics, text, verbatim } of norms.clauses) {
    const id = `${doc} ${clause}`;
    assert(!seen.has(id), `${id} stands twice`);
    seen.add(id);
    assert(clause && section && text.length > 10 && Array.isArray(topics), id);
    assert(page > 0 && pdf_page > 0 && typeof verbatim === 'boolean', id);
    assert(['requirement', 'recommendation', 'exception', 'definition'].includes(kind), `${id}: ${kind}`);
  }
});

test('the clauses that remarks cite are in the index word for word', () => {
  const cited = {
    dbn_2_5_23_2025: ['5.11', 'Таблиця 6.1', '6.1.9', 'Таблиця 6.2', '6.1.11', 'Таблиця 6.5', '7.22', '7.23', '7.24', '7.25', '7.26', '7.27', '8.4', '8.5', '8.6', '8.7', 'Таблиця 8.1', '13.1', '14.6', 'Д.3.2', 'Д.3.5', 'Д.3.6', 'И.2', 'И.8', 'И.9'],
    pue_2026: ['1.1.13', '1.7.62', '1.7.69', '1.7.81', '1.7.82', 'Таблиця 2.1.16', '3.1.11', '3.1.12', '3.1.17', '3.1.32', '6.2.10'], napb_2014: ['IV.1.12', 'IV.1.16', 'IV.1.17'],
  };
  for (const [doc, clauses] of Object.entries(cited)) for (const clause of clauses) {
    assert.equal(norms.clauses.find(entry => entry.doc === doc && entry.clause === clause)?.verbatim, true, `${doc} ${clause}`);
  }
});

test('a clause that is marked as word for word is not cut off', () => {
  // A list goes on after ";" or ":". Tables and captions may end without a full stop.
  assert.deepEqual(norms.clauses.filter(({ verbatim, text }) => verbatim && /[;:,]$/.test(text.trim())).map(({ doc, clause }) => `${doc} ${clause}`), []);
  assert.match(norms.clauses.find(({ doc, clause }) => doc === 'pue_2026' && clause === '2.1.86').text, /и\) конструкційного виконання електропроводки\.$/);
});

test('search does not depend on the form of a word', () => {
  const found = query => norms.search(query, 5).map(({ clause }) => clause.clause);
  for (const word of ['плита', 'плити', 'плиту', 'індукція']) assert(found(word).includes('7.23'), word);
  for (const word of ['бойлер', 'бойлера', 'водонагрівач']) assert(found(word).includes('13.1'), word);
  assert.equal(found('узо ванная')[0], '7.25');
  assert.equal(found('УЗДП пожежна сигналізація')[0], 'Д.3.5');
  assert.equal(found('блок живлення 24в')[0], '1.7.69');
  for (const number of ['7.24', 'Д.3.5', 'IV.1.16', '3.1.32']) assert.equal(found(`п. ${number}`)[0], number);
  for (const [query, clause] of [['п.7.23', '7.23'], ['И.2', 'И.2'], ['пункти И.8', 'И.8'], ['Таблиця 7.1', 'Таблиця 7.1'], ['табл. 8.1', 'Таблиця 8.1'], ['рис. д.1', 'Рисунок Д.1'], ['ІV.1.16', 'IV.1.16']]) {
    assert.equal(found(query)[0], clause, query);
  }
  assert.deepEqual(norms.clauses.filter(({ clause }) => !norms.search(clause, 4).some(hit => hit.clause.clause === clause)).map(({ clause }) => clause), [], 'every clause is found by its number');
  const first = query => { const [{ clause }] = norms.search(query, 1); return `${clause.doc} ${clause.clause}`; };
  assert.equal(first('ДБН В.2.2-15:2019 п. 7.49'), 'dbn_2_2_15_2019 7.49');
  assert.equal(first('ДБН В.2.5-23:2025, п. 7.49'), 'dbn_2_5_23_2025 7.49');
  assert.equal(first('п. 1.1.13 ПУЕ:2026'), 'pue_2026 1.1.13');
  assert.equal(first('НАПБ А.01.001-2014 IV.1.12'), 'napb_2014 IV.1.12');
  // The way remarks cite clauses.
  for (const [query, clauses] of [['п. 8.7, ПУЕ:2026 п. 3.1.32', ['dbn_2_5_23_2025 8.7', 'pue_2026 3.1.32']], ['п. 7.27, ПУЕ:2026 п. 1.1.13', ['dbn_2_5_23_2025 7.27', 'pue_2026 1.1.13']],
    ['НАПБ А.01.001-2014 п. IV.1.12, IV.1.17', ['napb_2014 IV.1.12', 'napb_2014 IV.1.17']], ['п. 7.49 ДБН В.2.2-15, п. 3.1.32 ПУЕ', ['dbn_2_2_15_2019 7.49', 'pue_2026 3.1.32']],
    ['п. 5.11, ПУЕ:2026 табл. 2.1.16', ['dbn_2_5_23_2025 5.11', 'pue_2026 Таблиця 2.1.16']], ['п. 8.5, табл. 6.1', ['dbn_2_5_23_2025 8.5', 'dbn_2_5_23_2025 Таблиця 6.1']]]) {
    assert.deepEqual(norms.search(query, 2).map(({ clause }) => `${clause.doc} ${clause.clause}`).sort(), clauses, query);
  }
  // A table names stoves in every row, but the rule for their line is in 7.23.
  for (const query of ['плита', 'переріз для плити', 'електрична плита']) assert.equal(found(query)[0], '7.23', query);
  assert.notEqual(found('плита 7.2 кВт')[0], '7.2', 'a power is not a number of a clause');
  assert.deepEqual(found('цемент щебінь'), []);
  assert.deepEqual(synonyms.filter(word => !norms.has(word)), [], 'words that the norms do not use');
});

test('every lamp of the catalogue counts as a lamp', () => {
  for (const name of ['lightspot', 'bra', 'hanging_light', 'led_lamp', 'crystal_chandelier', 'line_light', 'wall_spot']) {
    const bathroom = { rooms: { bath: { name: 'Ванна', items: ['bathtub_acryl'] } }, lines: [{ name: 'Світло', cable: 'wire_3_15', room: 'bath', to: [name], chain: [breaker({ current: 10 })] }] };
    assert(['must:wet_rcd', 'must:wet_light_poles', 'must:wet_afdd'].every(rule => drawn(bathroom).includes(rule)), `${name}: ${drawn(bathroom)}`);
  }
});

test('files of the editor and of the server are read, others are refused', () => {
  const plan = samplePlan({ lines: [{ name: 'Розетки' }] });
  for (const document of [plan, { plan, visual: '' }, { data: JSON.stringify(plan), save_id: 1 }]) assert.equal(openPlan(document).lines.length, 1);
  assert.throws(() => openPlan({ walls: [] }), /version 3/);
  assert.deepEqual([openPlan({ v: 3 }).lines, openPlan({ v: 3 }).findings], [[], []]);
});

test('a line without a name gets a remark without any service', () => {
  const plan = openPlan(samplePlan({ lines: [{ name: '' }, { name: 'Кухня' }] }));
  assert.deepEqual(drawnRemarks(plan).filter(({ rule }) => rule === 'unnamed_line').map(({ line }) => line), ['line1']);
});

test('a stove drawn as a socket is checked as a stove', async () => {
  const kitchen = { rooms: { kitchen: { name: 'Кухня' } } }, line = { name: 'Індукція', room: 'kitchen', to: ['socket_power'] };
  assert.deepEqual(rules(await remarksOf({ ...kitchen, lines: [line] }, { 'line1.stove': 0.9 })), ['must:stove_section']);
  assert.deepEqual(rules(await remarksOf({ ...kitchen, lines: [{ ...line, cable: 'wire_3_60' }] }, { 'line1.stove': 0.9 })), []);
  assert.deepEqual(rules(await remarksOf({ ...kitchen, lines: [{ ...line, cable: 'wire_3_60', to: ['socket_power', 'socket'] }] }, { 'line1.stove': 0.9 })), ['must:stove_line']);
  // Two poles and five cores may be two phases, for which the norm gives no section.
  const twoPhase = { ...line, cable: 'wire_5_25', chain: [afdd, rcd(), breaker({ poles: '2' })] };
  assert.deepEqual(rules(await remarksOf({ ...kitchen, lines: [twoPhase] }, { 'line1.stove': 0.9 })), ['unknown:stove_phases']);
  const [open] = await remarksOf({ ...kitchen, lines: [line] }, { 'line1.stove': 0.5 });
  assert.deepEqual([open.level, open.rule, open.clause, open.line], ['unknown', 'ask_stove', 'п. 7.23', 'line1']);
  assert.deepEqual(await remarksOf({ ...kitchen, lines: [line] }), []);
});

test('a stove needs its own line, whatever is on the others', async () => {
  const rooms = { kitchen: { name: 'Кухня' } }, stove = { name: 'Кухня', cable: 'wire_3_60', room: 'kitchen', to: ['wire_stove'] };
  const found = async (lines, answers) => (await remarksOf({ rooms, lines }, answers)).map(({ rule, line }) => `${line}:${rule}`);
  const undrawn = { name: 'Окрема силова розетка для електроплити', cable: null };
  assert.deepEqual(await found([stove, undrawn], { 'line1.heat': 0.9, 'line2.stove': 0.9 }), [], 'a stove on line 2 says nothing about line 1');
  assert.deepEqual(await found([stove], { 'line1.other_load': 0.9 }), ['line1:stove_line']);
  assert.deepEqual(await found([stove], { 'line1.other_load': 0.5 }), ['line1:ask_load']);
  assert.deepEqual(await found([undrawn], { 'line1.stove': 0.98, 'line1.socket': 0.98 }), [], 'the socket is the one of the stove');
  assert.deepEqual(await found([undrawn], { 'line1.stove': 0.98, 'line1.socket': 0.98, 'line1.other_load': 0.9 }), ['line1:stove_line']);
  assert.deepEqual(await found([{ ...stove, to: ['wire'] }], { 'line1.stove': 0.9 }), [], 'this outlet is the stove');
  assert.deepEqual(await found([{ ...stove, to: ['wire_oven'] }], { 'line1.stove': 0.9 }), ['line1:stove_line'], 'an oven stays an oven');
});

test('an open question is asked when a sure fact makes it matter', async () => {
  const plan = { rooms: { some: { name: 'Кімната' } }, lines: [{ name: 'Вивід', room: 'some', to: ['wire'], chain: [rcd(), breaker()] }] };
  assert.deepEqual(rules(await remarksOf(plan, { 'some.bathroom': 0.5 })), []);
  const [asked, ...others] = await remarksOf(plan, { 'some.bathroom': 0.5, 'line1.socket': 0.98 });
  assert.deepEqual([asked.rule, asked.room, asked.clause, others.length], ['ask_bathroom', 'some', 'п. 7.25, п. Д.3.6', 0]);
  assert.deepEqual(rules(await remarksOf(plan, { 'some.bathroom': 0.5, 'line1.socket': 0.5 })).sort(), ['unknown:ask_bathroom', 'unknown:ask_socket'], 'or together with another open question');
  const [sure] = await remarksOf(plan, { 'some.bathroom': 0.8, 'line1.socket': 0.98 });
  assert.deepEqual([sure.rule, sure.p], ['wet_afdd', 0.8], 'as sure as the least sure of its facts');
  assert.equal((await remarksOf(plan, { 'some.bathroom': 0.98, 'line1.socket': 0.75 }))[0].p, 0.75);
});

test('a remark names only the facts of its own line and rooms', async () => {
  const outlet = room => ({ name: `Вивід ${room}`, room, to: ['wire'], chain: [breaker()] });
  const plan = { rooms: { spa: { name: 'Spa' }, wash: { name: 'Wash' } }, lines: [outlet('spa'), outlet('wash')] };
  const told = (await remarksOf(plan, { 'spa.bathroom': 0.95, 'wash.bathroom': 0.8 })).map(({ line, p, text }) => [line, p, text.match(/Помещение «\w+»/g)]);
  assert.deepEqual(told, [['line1', 0.95, ['Помещение «Spa»']], ['line2', 0.8, ['Помещение «Wash»']]]);
  const stoves = (await remarksOf(plan, { 'line1.stove': 0.95, 'line2.stove': 0.8 })).map(({ line, p, text }) => [line, p, text.match(/По описанию/g).length]);
  assert.deepEqual(stoves, [['line1', 0.95, 1], ['line2', 0.8, 1]]);
});

test('a long plan does not need a check for every line', () => {
  const plan = openPlan(samplePlan({ lines: Array.from({ length: 60 }, (_, i) => ({ name: `Розетки ${i}`, chain: [breaker()] })) }));
  let checks = 0;
  const counted = { ...plan, findingsIf: facts => { checks++; return plan.findingsIf(facts); } };
  const said = new Map(plan.lines.map(({ id }, i) => [id, { socket: i % 2 ? 0.9 : 0.5 }]));
  assert.equal(judge(counted, said).length, 60);
  assert(checks <= 7, `${checks} checks`);
});

test('a note on a device of several lines describes none of them', () => {
  const plan = samplePlan({ lines: [{ name: 'Плита', note: 'Кабель у гофрі', chain: [breaker()] }, { name: 'Бойлер', chain: [breaker()] }] }), { devices } = plan.boards.board;
  devices.push({ id: 'common', ...rcd(), from: null, name: 'Плита + бойлер' });
  for (const device of devices.slice(0, 2)) device.from = 'common';
  assert.deepEqual(openPlan(plan).lines.map(({ notes }) => notes), [['Кабель у гофрі'], []]);
});

test('sockets next to a drawn stove need an RCD', async () => {
  const line = { name: 'Плита і розетки кухні', cable: 'wire_3_60', room: 'kitchen', to: ['wire_stove'], chain: [breaker()] };
  const found = await remarksOf({ rooms: { kitchen: { name: 'Кухня' } }, lines: [line] }, { 'line1.socket': 0.95, 'line1.other_load': 0.9 });
  assert.deepEqual(rules(found).sort(), ['must:socket_rcd', 'must:stove_line']);
});

test('a room is asked about only if its own devices matter', async () => {
  const plan = samplePlan({ rooms: { one: { name: 'Кімната 1' }, two: { name: 'Кімната 2' } }, lines: [{ name: 'Лінія', room: 'one', to: ['bra'], chain: [rcd(), breaker({ current: 10 })] }] });
  plan.items.outlet = { id: 'outlet', name: 'wire', id_room: 'two', pc: { x: 500, y: 100 }, width: 10, height: 10 };
  plan.cables_socket.cable1.vertexes.push({ id: 'outlet', type: 'multi', point: { x: 500, y: 100 } });
  plan.cables_socket.cable1.matrix = [[null, 1], [1, null]];
  const asked = async answers => (await checkTexts(openPlan(plan), jev(answers))).remarks.map(({ rule, room, line, p }) => [rule, room ?? line, p]);
  assert.deepEqual(await asked({ 'one.bathroom': 0.5, 'two.bathroom': 0.5 }), [['ask_bathroom', 'one', 0.5]]);
  assert.deepEqual(await asked({ 'one.bathroom': 0.95, 'two.bathroom': 0.8 }), [['wet_light_poles', 'line1', 0.95], ['wet_afdd', 'line1', 0.95]]);
  assert.deepEqual(await asked({ 'one.bathroom': 0.95, 'line1.socket': 0.8 }), [['mixed_line', 'line1', 0.8], ['wet_light_poles', 'line1', 0.95], ['wet_afdd', 'line1', 0.95]].sort((a, b) => (a[0] === 'mixed_line') - (b[0] === 'mixed_line')), 'the socket is in the other room');
});

test('a comment belongs to the room it was written for', () => {
  const plan = samplePlan({ rooms: { one: { name: 'А' }, two: { name: 'Б' } }, lines: [{ name: '', room: 'two', to: ['socket'], comments: ['збоку від кімнати'] }] });
  const [beside] = Object.values(plan.comments);
  beside.p = { x: 100, y: 100 };
  plan.comments.wall = { id: 'wall', text: 'на розгортці', plan: 'projections', prs: { room: 'two' }, p: { x: 100, y: 100 } };
  plan.comments.free = { id: 'free', text: 'на плані', plan: 'sockets', prs: { room: 'two' }, p: { x: 100, y: 100 } };
  assert.deepEqual(openPlan(plan).rooms.map(({ comments }) => comments), [['на плані'], ['збоку від кімнати', 'на розгортці']]);
});

test('a comment on a thermostat without a heating mat belongs to its line', () => {
  const [line] = openPlan(samplePlan({ rooms: { hall: { name: 'Хол' } }, lines: [{ name: '', room: 'hall', to: ['socket_thermo'], comments: ['Тепла підлога'] }] })).lines;
  assert.deepEqual([line.kinds, line.items, line.comments], [[], ['socket_thermo'], ['Тепла підлога']]);
});

test('sockets known only from the name need an RCD, but a blank field is not a mistake', async () => {
  const line = { name: 'Розетки спальні' }, yes = { 'line1.socket': 0.95 };
  const found = async chain => rules(await remarksOf({ lines: [{ ...line, chain }] }, yes));
  assert.deepEqual(await found([breaker()]), ['must:socket_rcd']);
  assert.deepEqual(await found([rcd({ leakage: 100 }), breaker()]), ['must:socket_rcd']);
  assert.deepEqual(await found([rcd({ leakage: undefined }), breaker()]), ['unknown:no_leakage']);
  assert.deepEqual(await found([rcd(), breaker()]), []);
  assert.deepEqual(await found([]), [], 'the missing device is already told by the check of the drawing');
  assert.deepEqual(rules(await remarksOf({ lines: [{ ...line, cable: null, chain: [breaker()] }] }, yes)), ['must:socket_rcd'], 'a line that is not drawn yet');
});

test('the same remark on two boards is told twice', async () => {
  const plan = samplePlan({ lines: [{ name: 'Розетки', chain: [breaker()] }] });
  const [device] = plan.boards.board.devices, [line] = plan.boards.board.lines;
  plan.boards.second = { ...plan.boards.board, id: 'second', devices: [{ ...device, id: 'other' }], lines: [{ ...line, id: 'line2', device: 'other', cables: [] }] };
  const { remarks } = await checkTexts(openPlan(plan), jev({ 'line1.socket': 0.9, 'line2.socket': 0.9 }));
  assert.deepEqual(remarks.map(({ rule, board, line }) => [rule, board, line]), [['socket_rcd', 'board', 'line1'], ['socket_rcd', 'second', 'line2']]);
  assert.equal(remarks[0].text, remarks[1].text);
});

test('an outlet of a bathroom that a text calls a socket gets the rules of bathrooms', async () => {
  const rooms = { bath: { name: 'Ванна' }, hall: { name: 'Хол' } }, chain = [rcd(), breaker()], yes = { 'line1.socket': 0.9 };
  const found = async (room, to) => rules(await remarksOf({ rooms, lines: [{ name: 'Розетка', room, to, chain }] }, yes));
  assert.deepEqual(await found('bath', ['wire']), ['must:wet_afdd']);
  assert.deepEqual(await found('hall', ['wire']), []);
  assert.deepEqual(await found(['bath', 'hall'], ['wire']), [], 'nobody knows which outlet is the socket');
  assert.deepEqual(await found('bath', ['fan']), [], 'a fan is not a socket');
});

test('electric heating needs an RCD and arc fault detection', async () => {
  const heat = async chain => (await remarksOf({ rooms: { hall: {} }, lines: [{ name: 'Бойлер', room: 'hall', to: ['socket'], chain }] }, { 'line1.heat': 0.9 })).map(({ level, rule, text }) => `${level}:${rule} ${/нужно (.*)\./.exec(text)?.[1]}`);
  assert.deepEqual(await heat([rcd(), breaker()]), ['must:heat УЗДП']);
  assert.deepEqual(await heat([breaker()]), ['must:heat УЗО и УЗДП']);
  assert.deepEqual(await heat([afdd, rcd(), breaker()]), []);
});

test('a room that a text shows to be a bathroom gets the rules of bathrooms', async () => {
  const plan = { rooms: { spa: { name: 'Master bath' } }, lines: [{ name: 'Світло', cable: 'wire_3_15', room: 'spa', to: ['bra'], chain: [rcd(), breaker({ current: 10 })] }] };
  assert(!drawn(plan).some(rule => rule.includes('wet')));
  const found = await remarksOf(plan, { 'spa.bathroom': 0.95 });
  assert.deepEqual(rules(found), ['must:wet_light_poles', 'must:wet_afdd']);
  assert.match(found[0].text, /^Помещение «Master bath» похоже на ванную/);
  assert.deepEqual(rules(await remarksOf(plan, { 'spa.bathroom': 0.5 })), ['unknown:ask_bathroom']);
  assert.deepEqual(rules(await remarksOf(plan, { 'spa.damp': 0.9 })), ['unknown:damp_room']);
  const known = openPlan(samplePlan({ ...plan, rooms: { spa: { name: 'Ванна' } } }));
  assert(!Object.keys(planRequests(known)[0].questions).some(key => key.endsWith('.bathroom')), 'what the drawing shows is not asked');
});

test('other facts from texts', async () => {
  const chain = [afdd, breaker()], line = { name: 'Лінія', chain };
  const found = async (answers, change = {}) => rules(await remarksOf({ lines: [{ ...line, ...change }] }, answers));
  assert.deepEqual(await found({ 'line1.fire_safety': 0.9 }), ['must:fire_afdd']);
  assert.deepEqual(await found({ 'line1.fire_safety': 0.5 }), ['unknown:ask_fire']);
  assert.deepEqual(await found({ 'line1.fire_safety': 0.9 }, { chain: [breaker()] }), [], 'no arc fault detection, nothing to forbid');
  assert.deepEqual(await found({ 'line1.bundled': 0.9 }), ['unknown:bundled']);
  assert.deepEqual(await found({ 'line1.hot': 0.9 }), ['unknown:hot']);
  assert.deepEqual(await found({ 'line1.combustible': 0.9 }), ['unknown:combustible']);
  assert.deepEqual(await found({ 'line1.ev_charger': 0.9 }), ['advice:ev_charger']);
  const reserve = samplePlan({ lines: [{ name: 'Лінія', chain: [breaker()] }] }), { devices } = reserve.boards.board;
  devices.push({ id: 'source', kind: 'generator', from: null }, { id: 'arc', ...afdd, from: 'source' }, { id: 'switch', kind: 'changeover', from: null, reserve: 'arc' });
  devices[0].from = 'switch';
  assert((await checkTexts(openPlan(reserve), jev({ 'line1.fire_safety': 0.9 }))).remarks.some(({ rule }) => rule === 'fire_afdd'), 'arc fault detection on the second supply');
  const [voltage] = await remarksOf({ lines: [line] }, { 'line1.low_voltage': 0.9 });
  assert.deepEqual([voltage.level, voltage.clause], ['unknown', 'ПУЕ:2026 п. 1.7.69']);
  const extra = async request => { const reply = await jev()(request); return { ...reply, answers: { ...reply.answers, 'line_1.fire_safety': { type: 'noul', noul: 0.99 } } }; };
  assert.deepEqual((await checkTexts(openPlan(samplePlan({ lines: [{ ...line, chain: [breaker()] }] })), extra)).remarks, [], 'an answer that nobody asked for');
  const [laying] = await remarksOf({ lines: [line] }, { 'line1.laying_known': 0.9, 'line1.laying': 'conduit' });
  assert.deepEqual([laying.rule, laying.laying], ['laying_in_text', ['B2']]);
  assert.match(laying.text, /похоже на «В трубе, гофре или узкой пустоте»\./);
  assert.deepEqual(await found({ 'line1.laying_known': 0.9, 'line1.laying_other': 0.9 }), [], 'a tray is not among the ways of the board');
  const [cavity] = await remarksOf({ lines: [line] }, { 'line1.laying_known': 0.9, 'line1.laying': 'cavity' });
  assert.deepEqual(cavity.laying, ['B1', 'B2'], 'the height of the cavity decides, and only the user knows it');
  assert.deepEqual(await found({ 'line1.laying_known': 0.9 }, { laying: 'C' }), []);
});

test('one line for the sockets of a kitchen and of a bedroom', async () => {
  const plan = to => ({ rooms: { kitchen: { name: 'Кухня' }, kids: { name: 'Дитяча' } }, lines: [{ name: 'Розетки', room: ['kitchen', 'kids'], to }] });
  const answers = { 'kitchen.kind_known': 0.9, 'kitchen.kind': 'kitchen', 'kids.kind_known': 0.9, 'kids.kind': 'living_or_bedroom' };
  assert.deepEqual(rules(await remarksOf(plan(['socket']), answers)), ['advice:mixed_rooms']);
  const third = plan(['socket']);
  third.rooms.other = { name: 'Кімната 3' };
  third.lines[0].room.push('other');
  assert.equal((await remarksOf(third, { ...answers, 'kids.kind_known': 0.8, 'other.kind_known': 0.02, 'other.kind': 'corridor' }))[0].p, 0.8, 'a room that nobody knows does not count');
  assert.deepEqual(await remarksOf(plan(['lightspot']), answers), [], 'lamps may share a line');
  assert.deepEqual(await remarksOf(plan(['socket']), { ...answers, 'kids.kind_known': 0.2 }), [], 'nobody knows what the room is');
});

test('only texts are sent, and a long plan goes in portions', async () => {
  const plan = samplePlan({ rooms: { hall: { name: 'Хол' } }, lines: [
    { name: 'Щось', note: 'примітка', room: 'hall', to: ['socket'], comments: ['біля дверей'] }, { name: '', to: [] },
  ] });
  plan.comments.far = { id: 'far', text: 'не про цю лінію', id_item: 'none', p: { x: 9000, y: 9000 } };
  plan.boards.board.name = 'Щит на вулиці Прикладній';
  const requests = planRequests(openPlan(plan));
  assert.deepEqual(requests.map(({ state }) => state), [
    { rooms: { room_1: { names: ['Хол'], items: ['socket'], comments: ['біля дверей'] } } },
    { lines: { line_1: { name: 'Щось', rooms: ['Хол'], items: ['socket'], notes: ['примітка'], comments: ['біля дверей'] } } },
  ]);
  const long = openPlan(samplePlan({ lines: Array.from({ length: 40 }, (_, i) => ({ name: `Лінія ${i}` })) }));
  assert.equal(planRequests(long).length, 3);
  assert(planRequests(long).every(request => JSON.stringify(request).length < 120_000), 'a request has to fit into 64 thousand tokens');
  assert.equal((await checkTexts(long, jev({ 'line40.bundled': 0.9 }))).remarks[0].line, 'line40');
  assert.deepEqual((await checkTexts(openPlan({ v: 3 }), () => assert.fail('nothing to ask'))).remarks, []);
});

test('a described design is compared with the clauses that were found', async () => {
  const compare = answers => checkSituation('Однофазна електроплита, кабель 4 мм²', norms, jev(answers), 3);
  const yes = { 'clause_1.relevant': 0.9 };
  assert.equal((await compare({ ...yes, 'clause_1.conflict': 0.9 })).status, 'conflict');
  assert.equal((await compare({ ...yes, 'clause_1.conflict': 0.9, 'clause_1.force': 'recommendation' })).status, 'review', 'nobody breaks a recommendation');
  const short = { search: () => [{ clause: { title: 'ДБН', clause: '7.1', text: 'Скорочений текст', verbatim: false } }] };
  assert.equal((await checkSituation('Будинок 40 кВт', short, jev({ ...yes, 'clause_1.conflict': 0.99 }))).status, 'review', 'a shortened text proves nothing');
  const advice = { search: () => [{ clause: { ...norms.clauses.find(({ clause, doc }) => clause === '14.13' && doc === 'dbn_2_5_23_2025'), verbatim: true } }] };
  assert.equal((await checkSituation('Вимикач біля одного входу', advice, jev({ ...yes, 'clause_1.conflict': 0.99, 'clause_1.force': 'requirement' }))).status, 'review', 'the index knows that it is a recommendation');
  assert.equal((await compare({ ...yes, 'clause_1.conflict': 0.5 })).status, 'review');
  const fine = await compare(yes), nothing = await compare({});
  assert.deepEqual([fine.status, fine.applicable.length], ['no_conflict_seen', 1]);
  assert.deepEqual([nothing.status, nothing.applicable.length], ['no_clauses', 0], 'no clause passed, so nothing was compared');
  assert.equal((await checkSituation('цемент щебінь', norms, () => assert.fail('nothing to ask'))).status, 'no_clauses');
});

// ---- TypeSafe ----

const seen = [];
let replies = [];
const service = createServer(async (request, response) => {
  const parts = [];
  for await (const part of request) parts.push(part);
  seen.push({ key: request.headers.authorization, body: JSON.parse(Buffer.concat(parts)) });
  const { status = 200, headers = {}, body } = replies.length > 1 ? replies.shift() : replies[0];
  response.writeHead(status, headers).end(typeof body === 'string' ? body : JSON.stringify(body));
}).listen(0, '127.0.0.1');
await once(service, 'listening');
const directory = await mkdtemp(join(tmpdir(), 'rplanner-norms-'));
after(async () => {
  service.close();
  await rm(directory, { recursive: true, force: true });
});
const baseUrl = `http://127.0.0.1:${service.address().port}`;

test('a failed call is an error and never an answer', async () => {
  const ask = typesafeClient({ apiKey: 'secret', baseUrl, pause: 1 }), request = { state: {}, questions: { a: { type: 'noul' } } };
  const good = { body: { model: 'jev', answers: { a: { type: 'noul', noul: 1 } }, usage: { input_tokens: 1e6 } } };
  replies = [{ status: 503, body: 'busy' }, { status: 429, headers: { 'retry-after': '0' }, body: {} }, good];
  assert.deepEqual(await ask(request), { model: 'jev', answers: good.body.answers, tokens: 1e6, dollars: 0.042 });
  assert.equal(seen.length, 3);
  assert.deepEqual([seen[0].key, seen[0].body.model], ['Bearer secret', 'jev-1.16.0']);
  replies = [{ status: 401, body: { detail: 'bad key' } }];
  await assert.rejects(ask(request), /401: bad key/);
  assert.equal(seen.length, 4, 'a wrong key is not tried again');
  replies = [{ status: 500, body: 'no' }];
  await assert.rejects(ask(request), /500/);
  replies = [{ body: { answers: {} } }];
  await assert.rejects(ask(request), /without a valid answer: a/);
  const options = { state: {}, questions: { a: { type: 'choice', criteria: { yes: '', no: '' } } } };
  for (const [asked, answer] of [[request, { type: 'noul', noul: null }], [request, { type: 'noul', noul: '0.9' }], [request, { type: 'noul', noul: 1.2 }], [request, { type: 'choice', noul: 0.9 }], [request, {}],
    [options, { type: 'choice', choice: 'maybe' }], [options, { type: 'choice', choice: null }], [options, { type: 'choice', choice: ['yes'] }], [options, { type: 'noul', noul: 0.9 }]]) {
    replies = [{ body: { answers: { a: answer } } }];
    await assert.rejects(ask(asked), /without a valid answer: a/, JSON.stringify(answer));
  }
  await assert.rejects(typesafeClient({ apiKey: '', baseUrl })(request), /TYPESAFE_API_KEY/);
});

const run = (args, env = {}) => new Promise(done => {
  const cli = fileURLToPath(new URL('../tools/norms/cli.mjs', import.meta.url));
  execFile(process.execPath, [cli, ...args], { env: { ...process.env, TYPESAFE_API_KEY: 'secret', TYPESAFE_BASE_URL: baseUrl, ...env } },
    (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }));
});

test('the command line sends nothing unless it is told to', async () => {
  const file = join(directory, 'sample.plan'), before = seen.length;
  await writeFile(file, JSON.stringify({ plan: samplePlan({ rooms: { hall: { name: 'Хол' } }, lines: [{ name: 'Тест', room: 'hall', to: ['socket'], chain: [breaker()] }] }) }));
  const [local, dry, help, unknown, search] = await Promise.all([
    run(['check-plan', file]), run(['check-plan', file, '--jev', '--dry-run']), run(['-h']), run(['chek-plan', file]), run(['search', '7.23', '--json']),
  ]);
  assert.match(local.stdout, /ОБЯЗАТЕЛЬНО \(ЩО; п\. 7\.24\): Л1 Тест: розеткам нужно УЗО/);
  assert.match(local.stdout, /не проверялись/);
  assert.equal(JSON.parse(dry.stdout)[1].state.lines.line_1.name, 'Тест');
  assert.match(help.stdout, /check-plan/);
  assert.deepEqual([help.code, unknown.code], [0, 1]);
  assert.equal(JSON.parse(search.stdout)[0].clause.clause, '7.23');
  const refused = await Promise.all([run(['ask', '7.23', '--jev', '--dry-run']), run(['ask', '7.23', '--jev']), run(['search', '7.23', '--jev']), run(['check-plan', file, '--dry-run'])]);
  assert.deepEqual(refused.map(({ code }) => code), [1, 1, 1, 1]);
  assert.equal(seen.length, before);

  // The remarks about the drawing are shown even when the service fails.
  replies = [{ status: 401, body: { detail: 'bad key' } }];
  const [failed, keyless] = await Promise.all([run(['check-plan', file, '--jev']), run(['check-plan', file, '--jev', '--json'], { TYPESAFE_API_KEY: '' })]);
  assert.match(failed.stdout, /розеткам нужно УЗО[^]*НЕ проверены/);
  assert.match(failed.stderr, /401: bad key/);
  assert.equal(failed.code, 1);
  assert.match(JSON.parse(keyless.stdout).error, /TYPESAFE_API_KEY/);
  assert(JSON.parse(keyless.stdout).drawn.length > 0);
});
