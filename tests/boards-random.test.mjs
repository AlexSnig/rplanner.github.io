// Made-up boards, always the same ones, built the way real houses have them: with a meter, an inverter and its bypass, a generator, a second inlet.
// Wherever protect() puts the protection of the board, no line may lose a way of its supply, and an arc fault device has a breaker before it wherever
// there is one for all lines. For more boards: BOARDS=1000 and another SEED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const boards = createRequire(import.meta.url)('../files/js/v2/boards.js');
let seed = Number(process.env.SEED) || 7;
const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 2 ** 31, pick = list => list[Math.floor(random() * list.length)], chance = share => random() < share;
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
  // How an ordinary board begins: the main breaker comes from the section, "outside" is the breaker before the board.
  const STARTS = [['breaker'], ['meter', 'breaker'], ['breaker', 'meter'], ['switch', 'breaker'], ['switch', 'meter', 'breaker'], ['breaker', 'spd'], ['meter', 'breaker', 'spd'], ['outside', 'meter'], ['outside', 'switch']];
  for (let i = 0; i < (Number(process.env.BOARDS) || 150); i++) {
    boards.load({});
    const { id } = boards.setBoard({ phases: pick([null, null, '3']) }), board = () => boards.get(id), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id, log = [];
    let connected;
    const relays = () => board().devices.filter(({ phase }) => phase);
    const trunk = () => boards.trunkOf(board()).map(({ id }) => id), end = () => trunk().at(-1) ?? null, isOpen = what => !boards.protectionOf(board())[what].length;
    const goesPast = from => [...trunk(), ...board().main ? [board().main] : []].some(id => !from || !boards.upstream(board(), from).some(one => one.id === id)) ? 'past' : '';
    // The steps that the window offers. New devices and groups go behind the last common one. A relay may stand beside that one.
    const steps = {
      protect(what = pick(Object.keys(CHOICES).filter(isOpen).concat('none'))) {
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
        if (board().phases !== '3' || !phase || (relays().length && first < 0 && relays()[0].from !== end())) return 'nothing';
        add('voltage_relay', relays()[0]?.from ?? (first < 0 ? place : place.slice(0, first)).at(-1)?.id, { phase });
        return phase;
      },
      group() {
        const second = pick([...boards.secondInletOf(board())]), from = second && chance(0.2) ? second : pick(relays())?.id ?? end(), past = goesPast(from), line = boards.setLine(id, { device: add('breaker', chance(0.3) ? add('rcd', from, { leakage: 30 }) : from) });
        if (chance(0.2)) boards.setBoard({ name: 'next', fed_by: line.id });
        return past;
      },
      aside() { // from any of the common devices, not the last one, or past all of them
        const from = pick([null, ...trunk()]), kind = pick(['', '', 'inverter', 'generator']);
        const place = kind === 'inverter' ? add('changeover', add('inverter', from), { reserve: from || add('breaker') }) : kind ? add('changeover', from || add('breaker'), { reserve: add('generator') }) : from;
        boards.setLine(id, { device: add('breaker', place) });
        return kind;
      },
      spare() { // it feeds nothing yet
        const kind = pick(['breaker', 'breaker', 'rcd', 'switch', 'meter']);
        add(kind, pick([null, ...trunk()]));
        return kind;
      },
      connect() { // a breaker that has been waiting for its line
        const device = pick(board().devices.filter(device => boards.hasBreaker(device) && isSpare(device)));
        if (!device) return 'nothing';
        const past = goesPast(device.id);
        boards.setLine(id, { device: connected = device.id });
        return past;
      },
      tidy() { // the user moves what goes past the main breaker behind the last common device
        const { past } = boards.besideMain(board()), device = pick(past);
        if (!device || device.from === end() || past.some(({ reserve }) => reserve)) return 'nothing'; // a change-over switch has two ways to move
        boards.setDevice(id, { id: device.id, from: end() });
        return 'it';
      },
      wire() { // a line right on something common
        if (end()) boards.setLine(id, { device: pick(trunk()) });
      },
      change() { // another kind of device in the same place
        const kinds = ['breaker', 'rcbo', 'switch', 'rcd'], device = pick(board().devices.filter(({ kind }) => kinds.includes(kind)));
        return device && [device.kind, 'to', boards.setDevice(id, { id: device.id, kind: pick(kinds) }).kind].join(' ');
      },
      move() {
        const device = pick(board().devices.filter(({ kind }) => kind !== 'generator')), below = device && boards.below(board(), device.id);
        const place = device && pick([null, ...board().devices.filter(({ id, kind }) => id !== device.id && kind !== 'spd' && !below.has(id) && id !== device.reserve).map(({ id }) => id)]);
        if (device) boards.setDevice(id, { id: device.id, from: place });
      },
      surge() { // with a breaker of its own. One that nobody has named, with nothing else behind it and something else before it, becomes another one of its own
        if (!isOpen('spd')) return 'nothing';
        const from = pick([boards.protectionOf(board()).breaker[0]?.id, trunk()[0]]), device = from && boards.findDevice(from).device, above = from ? boards.upstream(board(), from).slice(1) : [];
        const isBare = from && from !== board().main && boards.hasBreaker(device) && !feeds(device) && (board().inlet || above.some(one => boards.hasBreaker(one) || one.kind === 'changeover' || boards.isSource(one)));
        add('spd', add('breaker', from));
        return isBare ? 'past' : '';
      },
      outside() { boards.setBoard({ id, inlet: 50 }); },
      remove() {
        const device = pick(board().devices);
        if (device) boards.remove(device.id);
        return device?.kind;
      },
      swap() {
        const isOfGrid = id => boards.routes(board(), id).some(way => !way.some(boards.isSource)), change = pick(board().devices.filter(({ from, reserve }) => from && reserve && isOfGrid(from) !== isOfGrid(reserve))); // of two inlets of the grid the first one counts
        if (change) boards.setDevice(id, { id: change.id, from: change.reserve, reserve: change.from });
      }
    };
    const isBehindRcd = ({ id }) => boards.upstream(board(), id).some(device => boards.isSource(device) || boards.hasRcd(device)), isBehindAfdd = ({ id }) => boards.upstream(board(), id).some(boards.isAfdd);
    // All ways of a device from the inlet of this board, not from a source or a second inlet.
    const isOfInlet = way => !boards.isSource(way.at(-1)) && !boards.secondInletOf(board()).has(way.at(-1).id), waysOfGrid = id => boards.routes(board(), id).filter(isOfInlet);
    const leadsToSurge = ({ id, kind }) => kind === 'spd' || (['breaker', 'switch', 'other'].includes(kind) && board().devices.some(({ from }) => from === id) && board().devices.filter(({ from }) => from === id).every(leadsToSurge) &&
      !board().devices.some(({ reserve }) => reserve === id) && !board().lines.some(({ device }) => device === id));
    const isSpare = ({ id }) => !board().devices.some(({ from, reserve }) => [from, reserve].includes(id)) && !board().lines.some(({ device }) => device === id);
    // Surge protection of the whole board, not of a single group: it hangs at the inlet, on the main breaker of the user or on something that feeds other breakers. It may have a breaker of its own.
    const isApart = ({ id }) => {
      const feeder = boards.upstream(board(), id).find(device => !leadsToSurge(device));
      return !feeder || feeder.id === board().main || board().devices.some(device => device !== feeder && boards.hasBreaker(device) && !leadsToSurge(device) && boards.upstream(board(), device.id).includes(feeder));
    };
    // The main breaker that the user has named and the meter before all others are there for the whole board, whatever comes beside the way to them: as long as it has no line, or at all when
    // that breaker is the only one, because no other is given before the board. "beside" = what stands there now and is needed by nothing behind them.
    const feeds = ({ id }) => board().devices.some(({ from, reserve }) => [from, reserve].includes(id)) || board().lines.some(({ device }) => device === id);
    const isOnlyOne = main => Boolean(main) && !board().inlet && !boards.upstream(board(), main.id).slice(1).some(device => boards.hasBreaker(device) || boards.isSource(device));
    const anchors = () => {
      const all = trunk().map(id => boards.findDevice(id).device), meters = board().devices.filter(({ kind }) => kind === 'meter'), main = all.find(({ id }) => id === board().main), isOnly = isOnlyOne(main);
      const inUse = [hasLine, feeds, () => true].map(is => meters.filter(is)).find(({ length }) => length) || [];
      return { main, isOnly, meter: all.find(device => inUse.includes(device) && inUse.every(({ id }) => boards.upstream(board(), id).includes(device))) };
    };
    const isBehind = (guard, { id }) => boards.routes(board(), id).some(way => way.includes(guard)), hasLine = device => board().lines.some(line => line.device && boards.routes(board(), line.device).flat().includes(device));
    const besideOf = ({ main, meter, isOnly }) => board().devices.filter(device => [main, meter].some(anchor => {
      if (!anchor || !board().devices.includes(anchor) || boards.upstream(board(), anchor.id).some(({ phase }) => phase) || (hasLine(device) && (!isOnly || anchor !== main))) return false;
      const needed = new Set(board().devices.filter(device => isBehind(anchor, device)).flatMap(({ id }) => boards.routes(board(), id).flat()));
      return boards.routes(board(), device.id).flat().some(one => !needed.has(one) && !leadsToSurge(one));
    }));
    // Does all that this inlet feeds go through a device, on every way or on some? What stands before it and surge protection aside.
    const isCovered = (guard, isEvery, isAside = () => false) => board().devices.filter(device => !leadsToSurge(device) && !boards.upstream(board(), guard.id).includes(device) && !isAside(device))
      .every(({ id }) => waysOfGrid(id)[isEvery ? 'every' : 'some'](way => way.includes(guard)) || !waysOfGrid(id).length || (!isEvery && !isOfInlet(boards.routes(board(), id)[0]))); // a second inlet has its own
    if (chance(0.5)) {
      for (const step of [...pick(STARTS), ...chance(0.3) ? ['outside'] : []]) log.push(step === 'outside' ? steps.outside() || step : step in CHOICES ? steps.protect(step) : steps.device(step));
    } else if (chance(0.3)) log.push('start ' + [...chance(0.4) ? [pick(['generator', 'second inlet'])] : [], 'charged'].map(kind => steps.device(kind)).join(' and '));
    for (let step = 0; step < 9; step++) {
      const before = boards.protectionOf(board()), all = trunk().map(id => boards.findDevice(id).device), relay = all.findIndex(({ phase }) => phase), common = (relay < 0 ? all : all.slice(0, relay)).map(({ id }) => id), name = pick(['protect', 'protect', 'protect', 'device', 'device', 'relay', 'group', 'group', 'aside', 'aside', 'spare', 'connect', 'tidy', 'wire', 'change', 'move', 'surge', 'outside', 'swap', 'remove']), isOwn = ['change', 'move'].includes(name);
      const apart = board().devices.filter(device => device.kind === 'spd' && isApart(device) && !isBehindRcd(device)), exposed = apart.filter(device => !isBehindAfdd(device));
      const told = boards.besideMain(board()).past.length, known = anchors(), beside = besideOf(known), old = new Set(board().devices), hadLines = beside.some(hasLine) || (known.main && boards.upstream(board(), known.main.id).slice(1).some(({ id }) => board().lines.some(({ device }) => device === id))), lines = board().lines.filter(({ device }) => device && !beside.some(({ id }) => id === device)), ways = lines.flatMap(({ device }) => boards.routes(board(), device));
      // The user may have moved the main breaker to another supply. Then it is there for that one, whatever comes to the inlet.
      const hadMain = Boolean(board().main), isAway = hadMain && !isOfInlet(boards.upstream(board(), board().main)) && !trunk().includes(board().main);
      // Is there a change-over switch or an inverter that all lines are behind: on every way, or at least on the way from the grid?
      const isBehindJoint = ways => ways.length > 0 && ways[0].some(one => (one.reserve || boards.isSource(one)) && ways.every(way => way.includes(one)));
      const fed = lines.map(({ device }) => boards.upstream(board(), device)), onEvery = isBehindJoint(ways);
      const last = isBehindJoint(fed) && fed[0].find(one => (one.reserve || boards.isSource(one)) && fed.every(way => way.includes(one)));
      // What has no line yet: nothing, or spare breakers beside several lines, or something that is still to be used. Behind that switch or inverter it does not matter,
      // nor on the way from a generator.
      const unused = board().devices.filter(device => !ways.flat().includes(device) && !beside.includes(device) && !leadsToSurge(device) && waysOfGrid(device.id).length && !boards.upstream(board(), device.id).includes(last)), isForAll = !unused.length || (fed.length > 1 && unused.every(device => boards.hasBreaker(device) && isSpare(device)));
      // A breaker that is not the main one may begin a group as soon as an RCD, arc fault protection or a breaker outside stands before it, unless a
      // change-over switch or a meter behind it shows that it is there for all. A switch before surge protection alone may be there for that.
      const doubtful = all.findIndex((device, i) => (boards.hasBreaker(device) || leadsToSurge(device)) && device !== before.breaker[0] && !all.slice(i + 1).some(({ kind }) => ['changeover', 'inverter', 'meter'].includes(kind)));
      // An inverter at the inlet is the way of the grid as long as nothing else there feeds something. A main breaker feeds both.
      const isBesideInverter = all[0] && boards.isSource(all[0]) && board().devices.some(device => !device.from && !boards.isSource(device) && !leadsToSurge(device));
      log.push([name, steps[name]()].filter(Boolean).join(' '));
      const say = `board ${i}: ${log.join(', ')}`, now = boards.protectionOf(board()), isNew = what => log.at(-1) === 'protect ' + what && !before[what].length && now[what].length;
      if (name === 'connect' && common.includes(connected)) common.splice(common.indexOf(connected), 1); // the only breaker becomes that of the group
      const isSeen = ({ id, kind }) => kind === 'spd' || common.includes(id);
      if (['protect', 'outside'].includes(name) && doubtful >= 0) common.splice(doubtful);
      if (name === 'protect' && isBesideInverter) common.length = 0;
      // What is new beside the main breaker or the meter, or has just got its line there, changes nothing. Elsewhere what the user puts beside the common devices may take them
      // their place, and so may a removal, and a line that goes past them. A main breaker with nothing but surge protection behind it gives way to another supply beside it, and
      // with a breaker before the board to any group.
      const fresh = board().devices.filter(device => !old.has(device) || (name === 'connect' && device.id === connected)), next = anchors(), aside = besideOf(known), { main } = known;
      const givesWay = main && board().devices.filter(({ from }) => from === main.id).every(leadsToSurge) && !board().lines.some(({ device }) => device === main.id) && aside.some(device => feeds(device) && (board().inlet || device.reserve || boards.isSource(device)));
      const hasRival = known.meter && fresh.some(({ kind }) => kind === 'meter') && !feeds(known.meter); // nobody knows which of the two it is
      if (fresh.length && fresh.every(device => aside.includes(device)) && !givesWay && !hasRival) {
        assert.deepEqual(trunk(), all.map(({ id }) => id), `${say}: something beside the main breaker or the meter has changed what is common`);
      } else if (!['aside', 'spare', 'wire', 'change', 'move', 'remove'].includes(name) && !log.at(-1).endsWith(' past') && !givesWay && !(name === 'outside' && hadLines) && !(isNew('breaker') && hadMain) && !isAway) { // a new main breaker takes back what has gone past the old one
        for (const what of Object.keys(CHOICES)) for (const device of before[what].filter(isSeen)) assert.equal(now[what][0]?.id, device.id, `${say}: ${what} is not seen any more`);
        assert.deepEqual(trunk().filter(id => common.includes(id)), common, `${say}: something is not common any more`);
      }
      const { past } = boards.besideMain(board());
      for (const { device } of board().lines) if (device) for (const way of boards.routes(board(), device).slice(0, 1).filter(isOfInlet)) {
        if (next.isOnly && boards.upstream(board(), next.main.id).slice(1).includes(way[0])) continue; // it has no breaker at all, and that is told
        if (next.isOnly && !way.includes(next.main)) assert.equal(way.filter(device => past.includes(device)).length, 1, `${say}: nobody tells that a line goes past the main breaker`);
        else for (const id of trunk()) assert(way.some(device => device.id === id), `${say}: a line goes past a common device`);
      }
      const named = board().devices.find(({ id }) => id === board().main); // common or not
      assert(past.every(device => isOnlyOne(named) && !isBehind(named, device) && hasLine(device) && waysOfGrid(device.id).length), `${say}: something is told to go past the main breaker, but does not`);
      // What feeds the main breaker on another way cannot come behind it. It is told only for a line that hangs on it.
      for (const device of past) assert(!boards.routes(board(), board().main).flat().includes(device) || board().lines.some(line => line.device === device.id), `${say}: ${device.kind} is told, but it feeds the main breaker`);
      if (log.at(-1) === 'tidy it') assert(past.length < told, `${say}: it still goes past the main breaker`);
      for (const device of apart) if (board().devices.includes(device) && !isOwn) assert(!isBehindRcd(device), `${say}: surge protection has got behind an RCD`);
      for (const device of exposed) if (board().devices.includes(device) && !isOwn) assert(!isBehindAfdd(device), `${say}: surge protection has got behind arc fault protection`);
      if (isNew('spd')) assert(!isBehindRcd(now.spd[0]), `${say}: surge protection is put behind an RCD or a source`);
      // The main breaker covers all that this inlet feeds: groups, chargers of inverters, ways past them, devices without a line.
      if (isNew('breaker')) assert(isCovered(now.breaker[0], true), `${say}: something goes past the main breaker`);
      // An RCD and arc fault protection for all work on every supply of every line, if one place allows that. Else they cover all, also what has no line yet.
      for (const what of ['rcd', 'afdd']) if (isNew(what)) {
        const isFed = !lines.length || lines.some(({ device }) => waysOfGrid(device).length); // else the change-over switch still waits for the grid, and the check says so
        if (onEvery && isForAll && isFed) assert(lines.every(({ device }) => boards.routes(board(), device).every(way => way.includes(now[what][0]))), `${say}: ${what} does not work on every supply`);
        const isBehindRelay = boards.upstream(board(), now[what][0].id).some(({ phase }) => phase), isOnePhase = all.slice(relay).some(device => boards.hasBreaker(device) || ['changeover', 'inverter'].includes(device.kind)); // all of them stand behind one phase
        assert(!isBehindRelay || (isOnePhase && now[what][0].poles === '2'), `${say}: ${what} for three phases stands behind one of them`);
        const joint = isFed && isForAll && last, above = boards.upstream(board(), now[what][0].id), isAside = device => beside.includes(device) && [known.main, known.meter].some(anchor => anchor && (above.includes(anchor) || isBehind(now[what][0], anchor)));
        if (joint) { // the last one that all lines are behind: all that it feeds goes through the guard too, for example the charger of the next inverter
          assert(above.includes(joint), `${say}: ${what} stands before the change-over switch or the inverter that all lines are behind`);
          for (const device of board().devices.filter(device => !above.includes(device) && !leadsToSurge(device) && !isAside(device))) {
            for (const way of boards.routes(board(), device.id)) if (way.includes(joint)) assert(way.includes(now[what][0]), `${say}: ${what} does not cover everything behind the last change-over switch or inverter of all lines`);
          }
          continue;
        }
        if (all[0] && boards.isSource(all[0])) continue; // the grid comes through an inverter
        // What only charges an inverter without a line may stay outside, and so may what has no line beside the way to another input of a switch. With one line
        // the switch may be there for that line only, so what leads to it counts as well.
        const own = [now[what][0], ...fed.length === 1 && last ? [last] : []].flatMap(({ id }) => boards.routes(board(), id).flat()), isIdle = device => !hasLine(device) && (boards.isSource(device) || boards.upstream(board(), device.id).some(one => own.includes(one) && !above.includes(one)) ||
          (board().devices.some(({ from }) => from === device.id) && board().devices.filter(({ from }) => from === device.id).every(one => leadsToSurge(one) || isIdle(one))));
        assert(isCovered(now[what][0], false, device => own.includes(device) || isIdle(device) || isAside(device)), `${say}: ${what} does not cover everything`);
      }
    }
  }
});
