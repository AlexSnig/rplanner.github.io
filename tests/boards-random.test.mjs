// Made-up boards, always the same ones, built the way real houses have them: with a meter, an inverter and its bypass, a generator, a second inlet.
// Wherever protect() puts the protection of the board, no line may lose a way of its supply, and an arc fault device has a breaker before it wherever
// there is one for all lines. For more boards: BOARDS=1000 and another SEED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const boards = createRequire(import.meta.url)('../files/js/v2/boards.js');
let seed = Number(process.env.SEED) || 7;
const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31, pick = list => list[Math.floor(random() * list.length)], chance = share => random() < share;
const orders = list => list.length ? list.flatMap((one, i) => orders(list.toSpliced(i, 1)).map(rest => [one, ...rest])) : [[]];
const saved = () => { const plan = {}; boards.save(plan); return JSON.parse(JSON.stringify(plan)); };

// Each scheme adds what stands before the groups and returns the device behind which all of them stand, null = the inlet.
const SCHEMES = {
  'the grid alone': (add, before) => before,
  'an inverter in the way': (add, before) => add('inverter', before),
  'an inverter with a bypass': (add, before) => add('changeover', add('inverter', add('breaker', before)), { reserve: before && chance(0.5) ? before : add('breaker', before) }),
  'an inverter as the reserve': (add, before) => add('changeover', before, { reserve: add('inverter', chance(0.5) ? add('breaker', before) : before) }),
  'a generator': (add, before) => add('changeover', chance(0.5) ? add('breaker', before) : before, { reserve: chance(0.5) ? add('breaker', add('generator')) : add('generator') }),
  'the grid at the second input': (add, before) => add('changeover', add('generator'), { reserve: chance(0.5) ? add('inverter', before || add('breaker')) : before || add('breaker') }),
  'a generator before an inverter with a bypass': (add, before) => {
    const change = add('changeover', before || add('breaker'), { reserve: add('generator') });
    return add('changeover', add('inverter', add('breaker', change)), { reserve: change });
  },
  'an inverter or a generator as the reserve': (add, before) => add('changeover', chance(0.5) ? add('breaker', before) : before, { reserve: add('changeover', add('inverter', chance(0.5) ? add('breaker', before) : before), { reserve: add('generator') }) }),
  'two inlets and a generator': (add, before) => add('changeover', add('changeover', add('breaker', before), { reserve: add('breaker', null, { name: 'second' }) }), { reserve: add('generator') }),
  'a second inlet': (add, before) => add('changeover', add('breaker', before), { reserve: add('breaker', null, { name: 'second' }) })
};

function build(scheme) {
  boards.load({});
  const { id } = boards.setBoard({ phases: pick(['1', '3']), inlet: chance(0.3) ? 63 : null }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  const before = pick([null, null, 'meter', 'switch', 'breaker']), first = before && add(before);
  if (first && chance(0.3)) add('spd', chance(0.5) ? add('breaker', first) : first);
  let place = SCHEMES[scheme](add, first);
  if (chance(0.3)) place = add('voltage_relay', place);
  if (chance(0.3)) place = add('breaker', place); // a common one
  const second = boards.get(id).devices.find(({ name }) => name === 'second');
  if (second && chance(0.5)) boards.setLine(id, { name: 'of the second inlet', device: chance(0.5) ? add('breaker', second.id) : second.id });
  for (let i = 1 + Math.floor(random() * 3); i--;) boards.setLine(id, { device: add(pick(['breaker', 'rcbo']), chance(0.3) ? add('rcd', place, { leakage: 30 }) : place) });
  return id;
}

test('protection of the board keeps every way of the supply and works on each of them', () => {
  const names = Object.keys(SCHEMES);
  for (let i = 0; i < (Number(process.env.BOARDS) || 70); i++) {
    const scheme = names[i % names.length], id = build(scheme), start = saved(), own = new Set(boards.get(id).devices.map(({ id }) => id)), results = new Set();
    const old = route => route.filter(({ id }) => own.has(id)).map(({ id }) => id).join(), ways = line => boards.routes(boards.get(id), line.device);
    const known = new Map(boards.get(id).lines.map(line => [line.id, ways(line).map(old)]));
    const guarded = new Set(boards.get(id).lines.flatMap(line => ways(line)).filter(route => route.filter(boards.hasBreaker).length > 1).map(old)); // another breaker stands before that of the line
    for (const order of orders([['breaker', 40], ['spd', '2'], ['rcd', '300'], ['afdd', 'common']])) {
      boards.load(structuredClone(start));
      const say = `board ${i}, ${scheme}, ${order.map(([what]) => what).join(', ')}`, added = {};
      for (const [what, choice] of order) {
        if (boards.protectionOf(boards.get(id))[what].length) continue; // it has stood there before
        [added[what]] = boards.protect(id, what, choice);
        assert.deepEqual(boards.protectionOf(boards.get(id))[what], [added[what]], `${say}: ${what} is not seen`);
      }
      const board = boards.get(id);
      for (const line of board.lines) {
        const routes = ways(line), missing = known.get(line.id).filter(way => !routes.map(old).includes(way));
        assert.deepEqual(missing, [], `${say}: a line has lost a way of its supply`);
        for (const route of routes) {
          const isOfGrid = !boards.isSource(route.at(-1)) && !route.some(({ name }) => name === 'second');
          if (added.breaker && isOfGrid) assert(route.includes(added.breaker), `${say}: a way past the main breaker`);
          if (line.name) continue; // what the second inlet feeds is not behind the switch
          for (const what of ['rcd', 'afdd']) if (added[what]) assert(route.includes(added[what]), `${say}: a way without the common ${what}`);
          if (added.afdd && added.rcd) assert(route.indexOf(added.rcd) < route.indexOf(added.afdd), `${say}: the arc fault device stands first`);
          if (added.afdd && (guarded.has(old(route)) || (added.breaker && isOfGrid))) assert(route.slice(route.indexOf(added.afdd)).some(boards.hasBreaker), `${say}: no breaker before the arc fault device`);
        }
      }
      if (added.spd) assert(!boards.upstream(board, added.spd.id).some(device => boards.isSource(device) || boards.hasRcd(device)), `${say}: surge protection belongs to the grid, before any RCD`);
      const plan = saved();
      boards.load(structuredClone(plan));
      assert.deepEqual(saved(), plan, say);
      const nameOf = device => own.has(device?.id) ? device.id : device?.kind;
      results.add(boards.tree(boards.get(id)).map(({ device, depth, lines }) => [depth, nameOf(device), device.reserve && nameOf(boards.findDevice(device.reserve).device), ...lines.map(({ id }) => id)].join()).join('\n'));
    }
    assert.equal(results.size, 1, `board ${i}, ${scheme}: the order of the choices matters\n${[...results].join('\n\n')}`);
  }
});

test('what is common for a board stays so while the user puts it together step by step', () => {
  const CHOICES = { breaker: [40, null], spd: ['2', '1+2'], rcd: ['300', '100'], afdd: ['common'] };
  for (let i = 0; i < (Number(process.env.BOARDS) || 150); i++) {
    boards.load({});
    const { id } = boards.setBoard({ phases: pick([null, null, '3']) }), board = () => boards.get(id), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id, log = [];
    const relays = () => board().devices.filter(({ phase }) => phase);
    const trunk = () => boards.trunkOf(board()).map(({ id }) => id), end = () => trunk().at(-1) ?? null, isOpen = what => !boards.protectionOf(board())[what].length;
    // The steps that the window offers. New devices and groups go behind the last common one.
    const steps = {
      protect() {
        const what = pick(Object.keys(CHOICES).filter(isOpen).concat('none'));
        if (what !== 'none') boards.protect(id, what, pick(CHOICES[what]));
        return what;
      },
      device(kind = pick(['switch', 'meter', 'breaker', 'rcd', 'voltage_relay', 'inverter', 'generator', 'charged', 'second inlet'])) {
        const from = end();
        if (board().lines.length || (kind === 'second inlet' && trunk().some(id => boards.isSource(boards.findDevice(id).device)))) return 'nothing'; // behind an inverter it would be its bypass
        if (kind === 'generator') add('changeover', from, { reserve: chance(0.5) ? add('breaker', add('generator')) : add('generator') });
        else if (kind === 'charged') add('changeover', chance(0.5) ? add(pick(['breaker', 'switch']), from) : from, { reserve: add('inverter', chance(0.5) ? add('breaker', from) : from) });
        else if (kind === 'second inlet') add('changeover', from || add('breaker'), { reserve: add('breaker') });
        else add(kind, from, kind === 'rcd' ? { leakage: 30 } : {});
        return kind;
      },
      relay() { // one for each phase, side by side
        const phase = ['L1', 'L2', 'L3'][relays().length], place = trunk().map(id => boards.findDevice(id).device), first = place.findIndex(({ phase }) => phase);
        if (board().phases !== '3' || !phase) return 'nothing';
        add('voltage_relay', relays()[0]?.from ?? (first < 0 ? place : place.slice(0, first)).at(-1)?.id, { phase });
        return phase;
      },
      group() {
        const from = pick(relays())?.id ?? end(), line = boards.setLine(id, { device: add('breaker', chance(0.3) ? add('rcd', from, { leakage: 30 }) : from) });
        if (chance(0.2)) boards.setBoard({ name: 'next', fed_by: line.id });
      },
      aside() { // from any of the common devices, not the last one, or past all of them
        const from = pick([null, ...trunk()]), kind = pick(['', '', 'inverter', 'generator']);
        const place = kind === 'inverter' ? add('changeover', add('inverter', from), { reserve: from || add('breaker') }) : kind ? add('changeover', from || add('breaker'), { reserve: add('generator') }) : from;
        boards.setLine(id, { device: add('breaker', place) });
        return kind;
      },
      spare() { // it feeds nothing yet
        if (!board().lines.some(({ device }) => device)) return 'nothing';
        add(pick(['breaker', 'rcd', 'switch']), pick([null, ...trunk()]));
      },
      surge() { if (isOpen('spd')) add('spd', add('breaker', pick([boards.protectionOf(board()).breaker[0]?.id, trunk()[0]]))); },
      outside() { boards.setBoard({ id, inlet: 50 }); },
      remove() {
        const device = pick(board().devices);
        if (device) boards.remove(device.id);
        return device?.kind;
      },
      swap() {
        const second = boards.secondInletOf(board()), change = pick(board().devices.filter(({ from, reserve }) => from && reserve && !second.has(reserve))); // of two inlets of the grid the first one counts
        if (change) boards.setDevice(id, { id: change.id, from: change.reserve, reserve: change.from });
      }
    };
    // Surge protection that hangs on a common device or has a breaker of its own, not on the breaker of a group.
    const isApart = ({ id, from }) => !from || trunk().includes(from) || (['breaker', 'switch'].includes(boards.findDevice(from).device.kind) && isApart(boards.findDevice(from).device) &&
      !board().devices.some(other => other.id !== id && (other.from === from || other.reserve === from)) && !board().lines.some(({ device }) => device === from));
    const isBehindRcd = ({ id }) => boards.upstream(board(), id).some(device => boards.isSource(device) || boards.hasRcd(device));
    // All ways of a device from the inlet of this board, not from a source or a second inlet.
    const waysOfGrid = id => { const second = boards.secondInletOf(board()); return boards.routes(board(), id).filter(way => !boards.isSource(way.at(-1)) && !second.has(way.at(-1).id)); };
    const leadsToSurge = ({ id, kind }) => kind === 'spd' || (board().devices.some(({ from }) => from === id) && board().devices.filter(({ from }) => from === id).every(leadsToSurge));
    const isSpare = ({ id }) => !board().devices.some(({ from, reserve }) => [from, reserve].includes(id)) && !board().lines.some(({ device }) => device === id);
    // Does all that this inlet feeds go through a device, on every way or on some? What stands before it and surge protection aside.
    const isCovered = (guard, isEvery, isAside = () => false) => board().devices.filter(device => !leadsToSurge(device) && !boards.upstream(board(), guard.id).includes(device) && !isAside(device))
      .every(({ id }) => waysOfGrid(id)[isEvery ? 'every' : 'some'](way => way.includes(guard)) || !waysOfGrid(id).length);
    if (chance(0.3)) log.push('start ' + [...chance(0.4) ? [pick(['generator', 'second inlet'])] : [], 'charged'].map(kind => steps.device(kind)).join(' and '));
    for (let step = 0; step < 9; step++) {
      const before = boards.protectionOf(board()), all = trunk().map(id => boards.findDevice(id).device), relay = all.findIndex(({ phase }) => phase), common = (relay < 0 ? all : all.slice(0, relay)).map(({ id }) => id), name = pick(['protect', 'protect', 'protect', 'device', 'device', 'relay', 'group', 'group', 'aside', 'aside', 'spare', 'surge', 'outside', 'swap', 'remove']);
      // An RCD for three phases stands before a relay of one phase, also when the user has hung surge protection on that phase.
      const apart = board().devices.filter(device => device.kind === 'spd' && isApart(device) && !isBehindRcd(device) && !boards.upstream(board(), device.id).some(({ phase }) => phase)), ways = board().lines.filter(({ device }) => device).flatMap(({ device }) => boards.routes(board(), device));
      // Is there a change-over switch or an inverter that all lines are behind: on every way, or at least on the way from the grid?
      const isBehindJoint = ways => ways.length > 0 && ways[0].some(one => (one.reserve || boards.isSource(one)) && ways.every(way => way.includes(one)));
      const fed = board().lines.filter(({ device }) => device).map(({ device }) => boards.upstream(board(), device)), onEvery = isBehindJoint(ways), onGrid = isBehindJoint(fed);
      // What has no line yet: nothing, or spare breakers beside several lines, or something that is still to be used.
      const unused = board().devices.filter(device => !ways.flat().includes(device) && !leadsToSurge(device)), isForAll = !unused.length || (fed.length > 1 && unused.every(device => device.kind === 'breaker' && isSpare(device)));
      // A breaker that is not the main one may begin a group as soon as an RCD, arc fault protection or a breaker outside stands before it, unless a
      // change-over switch or a meter behind it shows that it is there for all.
      const doubtful = all.findIndex((device, i) => device.kind === 'breaker' && device !== before.breaker[0] && !all.slice(i + 1).some(({ kind }) => ['changeover', 'inverter', 'meter'].includes(kind)));
      // An inverter at the inlet is the way of the grid as long as nothing else there feeds something. A main breaker feeds both.
      const isBesideInverter = all[0] && boards.isSource(all[0]) && board().devices.some(device => !device.from && !boards.isSource(device) && !leadsToSurge(device));
      log.push([name, steps[name]()].filter(Boolean).join(' '));
      const say = `board ${i}: ${log.join(', ')}`, now = boards.protectionOf(board()), isNew = what => name === 'protect' && !before[what].length && now[what].length;
      const isSeen = ({ id, kind }) => kind === 'spd' || common.includes(id);
      if (['protect', 'outside'].includes(name) && doubtful >= 0) common.splice(doubtful);
      if (name === 'protect' && isBesideInverter) common.length = 0;
      // What the user puts beside the common devices may take them their place, and so may a removal.
      if (!['aside', 'spare', 'remove'].includes(name)) {
        for (const what of Object.keys(CHOICES)) for (const device of before[what].filter(isSeen)) assert.equal(now[what][0]?.id, device.id, `${say}: ${what} is not seen any more`);
        assert.deepEqual(trunk().filter(id => common.includes(id)), common, `${say}: something is not common any more`);
      }
      for (const { device } of board().lines) if (device) for (const way of waysOfGrid(device).slice(0, 1)) for (const id of trunk()) assert(way.some(device => device.id === id), `${say}: a line goes past a common device`);
      for (const device of apart) if (board().devices.includes(device)) assert(!isBehindRcd(device), `${say}: surge protection has got behind an RCD`);
      if (isNew('spd')) assert(!isBehindRcd(now.spd[0]), `${say}: surge protection is put behind an RCD or a source`);
      // The main breaker covers all that this inlet feeds: groups, chargers of inverters, ways past them, devices without a line.
      if (isNew('breaker')) assert(isCovered(now.breaker[0], true), `${say}: something goes past the main breaker`);
      // An RCD and arc fault protection for all work on every supply of every line, if one place allows that. Else they cover all, also what has no line yet.
      for (const what of ['rcd', 'afdd']) if (isNew(what)) {
        if (onEvery && isForAll) assert(board().lines.every(({ device }) => !device || boards.routes(board(), device).every(way => way.includes(now[what][0]))), `${say}: ${what} does not work on every supply`);
        const isBehindRelay = boards.upstream(board(), now[what][0].id).some(({ phase }) => phase), isOnePhase = all.slice(relay).some(({ kind }) => ['changeover', 'inverter', 'breaker'].includes(kind)); // all of them stand behind one phase
        assert(!isBehindRelay || (isOnePhase && now[what][0].poles === '2'), `${say}: ${what} for three phases stands behind one of them`);
        const joint = onGrid && isForAll && fed[0].find(one => (one.reserve || boards.isSource(one)) && fed.every(way => way.includes(one))), above = boards.upstream(board(), now[what][0].id);
        if (joint) { // the last one that all lines are behind: all that it feeds goes through the guard too, for example the charger of the next inverter
          assert(above.includes(joint), `${say}: ${what} stands before the change-over switch or the inverter that all lines are behind`);
          for (const device of board().devices.filter(device => !above.includes(device) && !leadsToSurge(device))) {
            for (const way of boards.routes(board(), device.id)) if (way.includes(joint)) assert(way.includes(now[what][0]), `${say}: ${what} does not cover everything behind the last change-over switch or inverter of all lines`);
          }
          continue;
        }
        if (all[0] && boards.isSource(all[0])) continue; // the grid comes through an inverter
        assert(isCovered(now[what][0], false, device => boards.routes(board(), now[what][0].id).flat().includes(device) || (boards.isSource(device) && isSpare(device))), `${say}: ${what} does not cover everything`);
      }
    }
  }
});
