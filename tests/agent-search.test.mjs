// Search words of agents, see files/js/v2/agent-search.js. The real catalogue is searched in mcp/tests/agent-safety.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { find, closest } = createRequire(import.meta.url)('../files/js/v2/agent-search.js');
const entries = [
  ['socket', 'Стандартная розетка', 'Стандартна розетка'], ['wire_3_25', 'Кабель 3 x 2.5', 'Кабель 3×2,5 мм²'], ['wire_3_15', 'Кабель 3 x 1.5', 'Кабель 3×1,5 мм²'],
  ['electric_box', 'Распред. короб', 'Розподільна коробка'], ['light_switch', '1-клавишный выключатель', '1-клавішний вимикач'], ['membrane', 'Мембранная изоляция'], ['bra', 'Светильник-бра'],
  ['led_strip', 'Светодиодная подсветка', 'Світлодіодне підсвічування'], ['electric_shield', 'Накладной электрощиток'], ['handrail_titled', 'Поручень'], ['window', 'Стандартное окно'], ['door_garage', 'Гаражные ворота'], ['toilet', 'Унитаз напольный'], ['ward', 'Шкаф гардеробный'], ['shelving', 'Стеллаж'], ['niche', 'Потолочная закладная'], ['tile', 'Плитка'], ['chair', 'Стул'], ['table', 'Стол'], ['beam', 'Потолочный ригель'], ['balcony', 'Балконный блок'], ['wire_3_100', 'Кабель 3 x 10'], ['stove', 'Плита электрическая'], ['heater', 'Тёплый пол'],
].map(([name, ...titles]) => ({ name, titles }));
const names = query => find(entries, query).found.map(({ name }) => name);

test('finds other forms, Ukrainian words and every way to write a cable', () => {
  for (const [query, name] of [['розетки', 'socket'], ['розеток', 'socket'], ['вимикачі', 'light_switch'], ['коробка', 'electric_box'], ['распаечная коробка', 'electric_box'], ['светодиодная лента', 'led_strip'],
    ['щит', 'electric_shield'], ['ELECTRIC_box', 'electric_box'], ['теплый пол', 'heater'], ['тёплый', 'heater'],
    ['кабель 3x2.5', 'wire_3_25'], ['кабель 3х2,5', 'wire_3_25'], ['3 × 2,5', 'wire_3_25'], ['wire_3_25', 'wire_3_25']]) assert.deepEqual(names(query), [name], query);
});

test('finds a cable by its section and Ukrainian words without a translation', () => {
  for (const [query, ...found] of [['2.5', 'wire_3_25'], ['2,5', 'wire_3_25'], ['кабель 1,5', 'wire_3_15'], ['вікно', 'window'], ['вікон', 'window'], ['гаражні ворота', 'door_garage'], ['унітаз', 'toilet'], ['шафа', 'ward'], ['стелаж', 'shelving']]) assert.deepEqual(names(query), found, query);
  assert(names('стеля').includes('niche'));
});

test('the longest known beginning of a word decides', () => {
  for (const [query, name] of [['стілець', 'chair'], ['стільці', 'chair'], ['стільчик', 'chair'], ['стіл', 'table'], ['балкон', 'balcony']]) assert.deepEqual(names(query), [name], query);
  assert.equal(names('балка')[0], 'beam');
  assert.deepEqual(names('ь'), []);
});

test('a number is not the beginning of another one', () => {
  // Digits of a name are no sizes, but the name itself can be asked for.
  assert.deepEqual([find(entries, 'кабель 25').partial, find(entries, 'кабель 3 2.5').found[0].name], [true, 'wire_3_25']);
  for (const query of ['кабель 3х2,5 мм²', 'кабель 3х2,5мм2', 'кабель 3x2.5 мм.кв.', 'кабель 3x2.5 кв. мм', '3x2.5mm2', '2,5 мм2']) assert.deepEqual([find(entries, query).partial, names(query)[0]], [false, 'wire_3_25'], query);
  assert.deepEqual([names('wire_3_25'), names('wire_3')], [['wire_3_25'], ['wire_3_25', 'wire_3_15', 'wire_3_100']]);
  for (const [query, ...found] of [['2,50', 'wire_3_25'], ['3x10', 'wire_3_100'], ['3x1', 'wire_3_15'], ['3x2', 'wire_3_25']]) assert.deepEqual(names(query), found, query);
  assert.deepEqual(['3x2', 'кабель 3×2', '3x1', '3x2.5', '3x10', '2,50'].map(query => find(entries, query).partial), [true, true, true, false, false, false]);
});

test('two numbers are the conductors and the section of one cable', () => {
  const cables = ['1x4', '2x4', '3x4', '4x4', '3x6', '3x2.5', '2x2.5'].map(size => ({ name: 'wire_' + size.replace(/\D/g, '_'), titles: [`Кабель ${size.replace('x', ' x ')}`] }));
  const ask = (query, entries = cables) => { const { found, partial } = find(entries, query); return [partial, found[0]?.titles[0].slice(7)]; };
  for (const query of ['кабель 3 2.5', 'кабель 3 2,5 мм²', 'кабель 3 на 2,5', 'кабель 2,5 мм² 3']) assert.deepEqual([ask(query), find(cables, query).found.length], [[false, '3 x 2.5'], 1], query);
  assert.deepEqual(ask('кабель 4 4 мм²'), [false, '4 x 4']);
  assert.equal(find(cables, 'кабель 6 6').partial, true, 'one 6 does not answer both');
  assert.equal(find(cables.filter(({ name }) => name !== 'wire_4_4'), 'кабель 4 4').partial, true);
  // The order is the user's when "на" or a unit tells it: there is no cable with 4 conductors of 3 mm².
  for (const query of ['кабель 4 на 3', 'кабель 6 на 3', 'кабель 6 3 мм²', 'кабель 4мм² на 6']) assert.equal(find(cables, query).partial, true, query);
  for (const query of ['кабель 3 на 6', 'кабель 6 мм² 3', 'кабель 6 3']) assert.deepEqual(ask(query), [false, '3 x 6'], query);
  // In the catalogue a cable has several titles, and each of them repeats its section.
  const real = cables.filter(({ name }) => name !== 'wire_4_4').map(({ name, titles: [title] }) => ({ name, titles: [title, title.replace('Кабель', 'Кабель с сечением'), title.replace(' x ', '×') + ' мм²'] }));
  for (const query of ['кабель 4 4 мм²', 'кабель 6 6']) assert.equal(find(real, query).partial, true, query);
  assert.deepEqual([ask('кабель 3 2.5', real), find(real, 'кабель 3 2.5').found.length], [[false, '3 x 2.5'], 1]);
});

test('a beam is no beginning of a balcony', () => {
  assert.deepEqual(names('балки'), ['beam']);
  assert.deepEqual(names('балконний'), ['balcony']);
});

test('puts the word itself first and leaves out letters inside other words', () => {
  assert.deepEqual(names('плита'), ['stove', 'tile']);
  assert.deepEqual(names('бра'), ['bra']);
  assert.deepEqual(names('led'), ['led_strip']);
  assert.deepEqual(names(''), entries.map(({ name }) => name));
});

test('says when only some of the words fit', () => {
  assert.deepEqual([find(entries, 'подвійна розетка').partial, names('подвійна розетка')], [true, ['socket']]);
  assert.deepEqual(find(entries, 'холодильник'), { found: [], partial: false });
});

test('corrects a letter or two, not a different word', () => {
  const fields = ['width', 'height', 'over_floor', 'name'];
  assert.deepEqual(['heigth', 'Height', 'over_flor', 'nonsense', 'x'].map(field => closest(field, fields)), ['height', 'height', 'over_floor', undefined, undefined]);
});
