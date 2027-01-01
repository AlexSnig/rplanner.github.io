// What the calculation tells about the sums of each phase, tried on made-up boards, always the same ones. The test finds the ways of the supply and places
// the loads by itself. What nobody has named may be on any of the three phases, so every way to spread it is tried, and a remark has to be true in each of
// them. For more boards: BOARDS=10000 and another SEED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), boards = require('../files/js/v2/boards.js'), calc = require('../files/js/v2/circuit-calc.js');
let seed = Number(process.env.SEED) || 7;
const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 2 ** 31, pick = list => list[Math.floor(random() * list.length)], chance = share => random() < share;
const PHASES = ['L1', 'L2', 'L3'], isThree = ({ poles }) => ['3', '4'].includes(poles), isSingle = device => ['1', '2'].includes(device.poles) || Boolean(device.phase && !isThree(device));
const total = list => list.reduce((sum, one) => sum + one, 0), isFive = line => line.cables[0].startsWith('five'); // a cable of three phases

// Three phases come in. Devices stand behind one another as it happens, with and without poles and phases. Every end feeds a line, not each has a load yet.
function build() {
  boards.load({});
  const { id } = boards.setBoard({ phases: pick(['3', '3', null]), inlet: chance(0.25) ? pick([16, 25, 40]) : null }), all = [];
  const add = (kind, from, fields) => all.push(boards.setDevice(id, { kind, from, ...fields }).id);
  add('breaker', null, { poles: pick(['4', '3', '3', null]), current: pick([16, 25, 32]), curve: 'C' });
  if (chance(0.3)) add(pick(['rcd', 'breaker', 'changeover']), all[0], { poles: '4', current: 25 });
  const roots = [...all];
  for (let n = 3 + Math.floor(random() * 7); n--;) {
    const from = pick([...roots, ...roots, ...all]), kind = pick(['breaker', 'breaker', 'breaker', 'breaker', 'rcd', 'voltage_relay', 'inverter', 'changeover']), isBreaker = kind === 'breaker';
    const fields = { phase: chance(0.3) ? pick(PHASES) : null, poles: pick(isBreaker ? ['1', '1', '1', '2', '3', null] : ['2', '2', '4', null]), ...isBreaker && { current: pick([10, 16, 20, 25]), curve: 'B' } };
    add(kind, from, kind === 'changeover' ? { ...fields, reserve: pick(all.filter(other => other !== from)) ?? null } : fields);
  }
  const { devices } = boards.get(id);
  for (const device of devices) if (!devices.some(({ from, reserve }) => [from, reserve].includes(device.id)) || chance(0.1)) {
    const line = boards.setLine(id, { device: device.id }), three = chance(0.25);
    boards.setLine(id, { id: line.id, cables: [(three ? 'five' : 'three') + line.id], laying: 'C', load: chance(0.2) ? null : pick([1000, 2300, 3220, 3500]) * (three ? 3 : 1) });
  }
  return boards.get(id);
}

// All ways from a device to the inlet: first straight from the grid, past an inverter. Of two alike the first input comes first.
function waysOf(board, id) {
  const device = board.devices.find(device => device.id === id);
  if (!device) return [[]];
  const inputs = (device.reserve ? [device.from, device.reserve] : [device.from]).map(next => waysOf(board, next)), grid = inputs.find(([way]) => !way.some(({ kind }) => kind === 'inverter')) || inputs[0];
  return [grid, ...inputs.filter(input => input !== grid)].flat().map(way => [device, ...way]);
}

// The loads behind a breaker, null = the one before the board: each on its first way through it. What is behind one device of a single phase is on the
// same phase, so the last one before the breaker is the place of a load. A name is about the normal supply of its device and tells the phase of all such
// devices on that way, whatever they feed. A line that is too much for its own breaker has a remark of its own and is not added up there.
function loadsOf(board, breaker, rating) {
  const loads = [], names = new Map(), normal = new Map(board.devices.map(device => [device, waysOf(board, device.id)[0]]));
  for (const line of board.lines.filter(({ load }) => load)) {
    const way = waysOf(board, line.device).find(way => !breaker || way.includes(breaker)), own = waysOf(board, line.device)[0], amps = line.load / 230;
    if (!way) continue;
    const place = way.slice(0, breaker ? way.indexOf(breaker) : way.length).filter(isSingle).pop(), three = isFive(line) && !place && !own.some(isSingle), isSmall = (three ? amps / 3 : amps) <= rating;
    const isDirect = own.find(({ kind }) => kind === 'breaker') === breaker;
    if (isSmall || !isDirect) loads.push({ line, amps, three, isSmall, isDirect, place: place || line });
  }
  for (const { place } of loads) {
    const phases = board.devices.filter(device => device.phase && isSingle(device) && normal.get(device).includes(place)).map(({ phase }) => phase);
    if (phases.length) names.set(place, new Set(phases));
  }
  return { loads, names };
}

// Who is told about in a remark, with the current: [a phase, the code of a device, "rest" or "any" phase, ampere].
function factsOf(text) {
  const [first, others = ''] = text.replaceAll('\u00a0', ' ').split(' Это если')[0].split(' Слишком много и '), number = text => Number(text.replace(',', '.'));
  const main = first.match(/вместе нужно ([\d,]+) А(?: на фазе ([A-Z]+\d+))?/);
  return main ? [[main[2] || 'any', number(main[1])], ...[...others.matchAll(/(L\d|Q[A-Z]+\d+|KV\d+|UZ\d+|остальн)(?:[^—]*?—|[^:]*:) ([\d,]+) А/g)].map(([, who, amps]) => [who === 'остальн' ? 'rest' : who, number(amps)])] : [];
}

test('what is told about the phases is true wherever the loads without a name are, and nothing that is sure is left out', () => {
  let checked = 0, unnamed = 0;
  for (let i = 0; i < (Number(process.env.BOARDS) || 3000); i++) {
    const board = build(), codes = boards.codes(board), cables = board.lines.map(line => ({ id: line.cables[0], type: isFive(line) ? 'wire_5_25' : 'wire_3_25', title: '', length: 1, ends: [] }));
    if (board.devices.some(({ kind, from }) => kind === 'inverter' && !from)) continue; // a supply of its own
    const reach = new Map(board.lines.map(({ id }) => [id, { metres: 10, ohms: 0.1 }])), consumers = new Map(cables.map(({ id }) => [id, [{ kind: 'socket', wet: false }]]));
    const told = calc.check(boards.survey({ cables, boxes: new Set() }), reach, consumers).filter(({ rule }) => rule.startsWith('load_'));
    const ofThree = board.devices.filter(device => device.kind === 'breaker' && waysOf(board, device.id).every(way => !way.some(isSingle)));
    for (const breaker of [...ofThree, ...board.inlet ? [null] : []]) {
      const rating = breaker?.current ?? board.inlet, { loads, names } = loadsOf(board, breaker, rating), say = `board ${i}, ${breaker ? codes.get(breaker.id) : 'the breaker before it'}`;
      const places = [...new Set(loads.filter(({ three }) => !three).map(({ place }) => place))], free = places.filter(place => !names.has(place)), devices = free.filter(place => !board.lines.includes(place));
      if ([...names.values()].some(({ size }) => size > 1) || free.length > 6) continue; // two names on one phase are told by another rule
      const spreads = Array.from({ length: 3 ** free.length }, (_, n) => new Map([...[...names].map(([place, [phase]]) => [place, phase]), ...free.map((place, i) => [place, PHASES[Math.floor(n / 3 ** i) % 3]])]));
      const sumOn = (is, list = loads) => total(list.map(one => one.three ? one.amps / 3 : is(one) ? one.amps : 0)), sums = spreads.map(phaseOf => Object.fromEntries(PHASES.map(phase => [phase, sumOn(({ place }) => phaseOf.get(place) === phase)])));
      const remarks = told.filter(({ device, line }) => breaker ? device === breaker.id : !device && !line), facts = remarks.flatMap(({ text }) => factsOf(text)), texts = remarks.map(({ text }) => text).join(' ');
      assert.equal(new Set(facts.map(([who]) => who)).size, facts.length, `${say}: one phase is told twice. ${texts}`);
      for (const [who, amps] of facts) {
        const device = board.devices.find(({ id }) => codes.get(id) === who);
        const least = Math.min(...sums.map((sum, n) => device ? sum[spreads[n].get(device)] : who === 'any' ? Math.max(...Object.values(sum)) : who === 'rest' ? Math.min(...Object.values(sum)) : sum[who]));
        assert(least >= amps - 0.06, `${say}: ${who} has ${least} A. ${texts}`);
        checked++;
        if (device) unnamed++;
      }
      // Each phase that is sure to have too much is told once, with all of its current, and so is each device whose phase nobody knows. The smaller of two main
      // breakers that all goes through tells enough, and a breaker that the lines stand right behind has a remark of its own.
      if (!breaker && board.devices.some(device => device.kind === 'breaker' && device.current <= rating && board.lines.every(line => waysOf(board, line.device)[0].includes(device)))) continue;
      const own = remarks.find(({ rule }) => rule === 'load_breaker');
      for (const [who, amps] of own ? factsOf(own.text) : []) if (PHASES.includes(who)) assert(Math.abs(amps - sumOn(({ place }) => names.get(place)?.has(who), loads.filter(({ isDirect }) => isDirect))) < 0.06, `${say}: ${who} is not ${amps} A. ${texts}`);
      if (own) continue;
      for (const is of [...PHASES.map(phase => ({ place }) => names.get(place)?.has(phase)), ...devices.map(device => ({ place }) => place === device)]) {
        if (!loads.some(one => !one.three && is(one)) || sumOn(is, loads.filter(({ isSmall }) => isSmall)) <= rating + 0.06) continue;
        assert(facts.some(([who, amps]) => who !== 'rest' && Math.abs(amps - sumOn(is)) < 0.06), `${say}: ${sumOn(is)} A are not told. ${texts}`);
      }
      for (const [who, amps] of facts) if (PHASES.includes(who)) assert(Math.abs(amps - sumOn(({ place }) => names.get(place)?.has(who))) < 0.06, `${say}: ${who} is not ${amps} A. ${texts}`);
      const known = PHASES.filter(phase => places.some(place => names.get(place)?.has(phase)));
      assert(facts.length <= known.length + devices.length + (devices.length ? 1 : 3 - known.length), `${say}: something is told twice. ${texts}`);
    }
  }
  assert(checked > 800 && unnamed > 200, `only ${checked} and ${unnamed} sums`);
});
