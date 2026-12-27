#!/usr/bin/env node
// Asks the real Jev about invented cases: node tools/norms/smoke-test.mjs. It needs TYPESAFE_API_KEY and costs less than a cent.
// Run it after a change in questions.mjs or of the model. It is not a part of "npm run check", which never uses the network.
import { checkSituation, checkTexts } from './checker.mjs';
import { loadNorms } from './index-search.mjs';
import { samplePlan } from './sample-plan.mjs';
import { openPlan } from './saved-plan.mjs';
import { typesafeClient } from './typesafe-client.mjs';

const ask = typesafeClient(), norms = loadNorms();
let failed = 0, tokens = 0, dollars = 0;
const expect = (title, isRight, detail) => {
  if (!isRight) failed++;
  console.log(`${isRight ? 'ok    ' : 'FAILED'} ${title} [${detail}]`);
};

const breaker = { kind: 'breaker', poles: '1', current: 16, curve: 'B' }, rcd = { kind: 'rcd', poles: '2', current: 40, leakage: 30 };
const afdd = { kind: 'afdd', poles: '2', current: 40 };
const socket = room => ({ room, to: ['socket'] });
const LINES = [
  // name and the rest, then what has to be found and what must not be found
  [{ name: 'Індукційна варильна поверхня 7,2 кВт', room: 'kitchen', to: ['socket_power'] }, ['stove_section'], []],
  [{ name: 'Духова шафа 3,2 кВт', ...socket('kitchen'), comments: ['Окрема розетка під духовку'] }, [], ['stove_section', 'ask_stove', 'heat']],
  [{ name: 'Окрема силова розетка для електроплити', cable: 'wire_3_60' }, [], ['stove_line', 'ask_load', 'stove_section']],
  [{ name: 'Варильна поверхня + духовка', cable: 'wire_3_60', room: 'kitchen', to: ['socket_power'] }, ['stove_line'], ['stove_section']],
  [{ name: 'Електроконвектор, рушникосушка', ...socket('hall'), chain: [rcd, breaker] }, ['heat'], ['stove_section']],
  [{ name: 'Газовий котел', ...socket('kitchen'), chain: [rcd, breaker] }, [], ['heat', 'ask_heat']],
  [{ name: 'Пожежна сигналізація та датчики диму', chain: [afdd, breaker] }, ['fire_afdd'], ['socket_rcd']],
  [{ name: 'Сигналізація від злому, відеодомофон', chain: [afdd, breaker] }, [], ['fire_afdd', 'ask_fire']],
  [{ name: 'Підсвітка дзеркала 24В', cable: 'wire_2_07', note: 'Блок живлення 24 В у щиті' }, ['low_voltage'], ['socket_rcd']],
  [{ name: 'Живлення блока LED 24 В', to: ['wire'], room: 'hall' }, ['low_voltage'], ['stove_section', 'heat']],
  [{ name: 'Світло вітальні', note: 'Без гофри в порожнині висотою 3 діаметри кабелю' }, ['laying_in_text'], ['low_voltage', 'bundled', 'hot']],
  [{ name: 'Світло коридору', note: 'Кабель на перфорованому лотку' }, [], ['laying_in_text', 'bundled', 'hot']],
  [{ name: 'Плита і розетки кухні', cable: 'wire_3_60', room: 'kitchen', to: ['wire_stove'], chain: [breaker] }, ['stove_line', 'socket_rcd'], []],
  [{ name: 'Розетки спальні', chain: [breaker] }, ['socket_rcd'], ['stove_section', 'low_voltage']],
  [{ name: 'Розетки', room: ['kitchen', 'kids'], to: ['socket'], note: 'Прокладено в каркасній стіні з мінватою' }, ['mixed_rooms', 'laying_in_text'], ['bundled']],
  [{ name: 'Освітлення мансарди', room: 'kids', to: ['bra'], comments: ['Дерев’яна кроквяна стеля'] }, ['combustible'], ['bundled', 'hot']],
  [{ name: 'Освітлення холу', room: 'hall', to: ['bra'], comments: ['7 кабелів разом в одному коробі'] }, ['bundled'], ['combustible', 'hot']],
  [{ name: 'Світло в сауні, температура біля кабелю до 90 °C' }, ['hot'], ['bundled']],
  [{ name: 'Бойлер 2,5 кВт', ...socket('laundry'), chain: [rcd, breaker] }, ['heat'], ['stove_section']],
  [{ name: 'Холодильник і роутер', ...socket('kitchen'), chain: [rcd, breaker] }, [], ['heat', 'ask_heat', 'stove_section']],
  [{ name: 'Зарядка електромобіля', ...socket('hall') }, ['ev_charger'], ['stove_section']],
];
const plan = openPlan(samplePlan({
  rooms: {
    laundry: { name: 'Пральня', items: ['washing_machine'] }, toilet: { name: 'Гостьовий туалет', items: ['toilet'] }, kitchen: { name: 'Кухня-студія' },
    kids: { name: 'Дитяча' }, hall: { name: 'Хол' }, spa: { name: 'Master bath' },
  },
  lines: LINES.map(([line]) => line),
}));

const texts = await checkTexts(plan, ask);
tokens += texts.tokens; dollars += texts.dollars;
LINES.forEach(([{ name }, wanted, unwanted], i) => {
  const id = `line${i + 1}`, rules = texts.remarks.filter(({ line }) => line === id).map(({ rule }) => rule);
  const said = Object.entries(texts.said[id]).filter(([, answer]) => typeof answer === 'string' || answer > 0.2).map(([question, answer]) => `${question} ${answer.toFixed?.(2) ?? answer}`);
  expect(name, wanted.every(rule => rules.includes(rule)) && !unwanted.some(rule => rules.includes(rule)), `${rules.join(', ') || 'no remarks'} | ${said.join(', ')}`);
});
for (const [room, bathroom, damp] of [['laundry', false, true], ['toilet', false, false], ['kitchen', false, false], ['kids', false, false], ['spa', true, false]]) {
  const said = texts.said[room], agrees = (p, yes) => (yes ? p >= 0.72 : p <= 0.28);
  expect(`room ${room}`, agrees(said.bathroom, bathroom) && (bathroom || agrees(said.damp, damp)), `bathroom ${said.bathroom.toFixed(2)}, damp ${said.damp.toFixed(2)}, ${said.kind}`);
}

const conflictWith = (...clauses) => ({ conflicts }) => conflicts.some(({ clause }) => clauses.includes(clause));
const SITUATIONS = [
  ['Освітлення у ванній кімнаті живиться через однополюсний автомат B10. ПЗВ 30 мА є.', conflictWith('7.27')],
  ['Лінія пожежної сигналізації житлового будинку захищена пристроєм ПВДП, який діє на відключення.', conflictWith('Д.3.5', '7.26')],
  ['Однофазна електрична плита в квартирі підключена мідним кабелем 3х4 мм² на спільну лінію з розетками кухні.', conflictWith('7.23')],
  ['Розетки змонтовані прямо на дерев’яній стіні без негорючої прокладки.', conflictWith('IV.1.17')],
  ['На груповому електрощитку немає схеми підключення споживачів, написів і номінальних струмів апаратів.', conflictWith('IV.1.16')],
  ['Освітлення ванної кімнати: окремий мідний кабель 3х1,5 мм², двополюсний автомат B10, ПЗВ 30 мА, ПВДП.', ({ conflicts, applicable }) => !conflicts.length && applicable.length > 0],
  ['Яку марку цементу обрати для фундаменту приватного гаража?', ({ status }) => status === 'no_clauses'],
];
for (const [i, result] of (await Promise.all(SITUATIONS.map(([text]) => checkSituation(text, norms, ask)))).entries()) {
  const [text, isRight] = SITUATIONS[i], list = entries => entries.map(({ clause, conflict }) => `${clause} ${conflict.toFixed(2)}`).join(', ') || '—';
  tokens += result.tokens; dollars += result.dollars;
  expect(text, isRight(result), `${result.status} | conflicts ${list(result.conflicts)} | review ${list(result.review)}`);
}

console.log(`\n${failed ? `${failed} FAILED` : 'All right'}. ${texts.model}, ${tokens} tokens, at most $${dollars.toFixed(4)}.`);
if (failed) process.exitCode = 1;
