// Reads a saved plan (v: 3) without a browser. The board modules of the editor run here as they are, in a context that has
// the plan under the names the editor gives it, so a file gets the same remarks as the "Щиты" window. mcp/tests/norms.test.mjs compares them.
import { readdirSync, readFileSync } from 'node:fs';
import vm from 'node:vm';

const MODULES = new URL('../../files/js/v2/', import.meta.url);
let scripts;

function modules() {
  const catalogue = readdirSync(new URL('app/', MODULES)).find(name => name.startsWith('planner.tools'));
  return scripts ??= [`app/${catalogue}`, 'boards.js', 'cable-routes.js', 'board-checks.js']
    .map(path => new vm.Script(readFileSync(new URL(path, MODULES), 'utf8'), { filename: path }));
}

// LIB.isPointOverPolygon of the core: with "edge" a point at a corner or within 0.5 cm of a side counts as inside. The core also takes
// a point a little beyond the end of a side. mcp/tests/norms.test.mjs compares both on random points.
export function isPointOverPolygon(point, polygon, edge = 1) {
  const isSame = (p, q) => Math.abs(p.x - q.x) <= 0.5 && Math.abs(p.y - q.y) <= 0.5;
  const distance = (p, q) => Number(Math.hypot(p.x - q.x, p.y - q.y).toFixed(4)); // the core rounds it too
  const isNear = (a, b) => {
    const [dx, dy] = [b.x - a.x, b.y - a.y], along = ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy);
    const foot = { x: a.x + along * dx, y: a.y + along * dy };
    return distance(point, foot) <= 0.5 && (isSame(foot, a) || isSame(foot, b) || distance(a, foot) + distance(b, foot) - distance(a, b) < 0.01);
  };
  let isInside = false;
  polygon.forEach((a, i) => {
    const b = polygon.at(i - 1);
    if (a.y > point.y !== b.y > point.y && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) isInside = !isInside;
  });
  return isInside || (edge === 1 && polygon.some((a, i) => isSame(point, a) || isNear(a, polygon.at(i - 1))));
}

// The core keeps the outline of a symbol only in memory and measures its scale from the icon (width_k and height_k).
// Only boxes and shields need it: a free end of a cable inside the outline is connected. mcp/tests/norms.test.mjs compares it with the editor.
const SCALE = { electric_box_wall: [1.12, 1], electric_shield: [1, 1.14], electric_shield_internal: [1, 1.7] };

export function outlineOf({ name, pc, width = 0, height = 0, angle = 0 }) {
  if (!pc) return [];
  const [kx, ky] = SCALE[name] ?? [1, 1], [w, h] = [width * kx / 2, height * ky / 2];
  const [sin, cos] = [Math.sin(angle * Math.PI / 180), Math.cos(angle * Math.PI / 180)];
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({ x: pc.x + x * cos - y * sin, y: pc.y + x * sin + y * cos }));
}

// .plan files keep the plan in "plan", the state of the local server keeps it as text in "data".
export function planOf(document) {
  let plan = document?.plan ?? document?.data ?? document;
  if (typeof plan === 'string') plan = JSON.parse(plan);
  if (plan?.v !== 3) throw new Error('Expected a plan of version 3. Open an older plan in the editor and save it first.');
  return plan;
}

const map = (records, change) => Object.fromEntries(Object.entries(records ?? {}).map(([id, value]) => [id, change(value)]));
const named = name => (name && name !== 'none' ? [name] : []);

// Rules of board-checks.js that depend on a fact, so a fact from a text can add only these, and only to its own line.
const RULES = {
  stove: ['stove_section', 'stove_phases', 'stove_line'],
  load: ['stove_line'], // something else next to a stove
  heat: ['heat', 'backup_heat'],
  socket: ['socket_rcd', 'no_leakage', 'backup_rcd', 'mixed_line', 'wet_afdd', 'backup_wet_afdd'],
  bathroom: ['wet_rcd', 'wet_afdd', 'wet_light_poles', 'no_poles', 'no_leakage', 'backup_rcd', 'backup_wet_afdd', 'backup_wet_light_poles'],
};
const LIGHT_RULES = ['wet_light_poles', 'backup_wet_light_poles', 'no_poles'], AFDD_RULES = ['wet_afdd', 'backup_wet_afdd']; // of bathrooms
const isLight = ({ kind }) => kind === 'lamp' || kind === 'strip';
const OUTLETS = ['wire', 'floor_wire', 'ceiling_wire']; // they do not say what is connected, unlike wire_oven
const isEntry = name => /^electric_(box|shield)/.test(name); // a comment on a box or a shield is not about one line

/**
 * @returns {{boards: Map<string, string>, laying: object, rooms: object[], lines: object[], findings: object[], findingsIf: (facts: object[]) => object[]}}
 *   findings = what boardChecks.check() says about the drawing,
 *   findingsIf([{line, kind: 'stove' | 'load' | 'heat' | 'socket'} | {room, kind: 'bathroom'}]) = what it adds when all these facts are true too.
 *   Each of these findings has "because", the facts it comes from.
 */
export function openPlan(document) {
  const plan = planOf(document);
  const context = {
    LIB: { isPointOverPolygon },
    ITEMS: map(plan.items, props => ({ props, polygon: outlineOf(props) })),
    ROOMS2: plan.rooms2 ?? {}, WALLS: plan.walls ?? {},
    CABLES_SOCKET: map(plan.cables_socket, cable => ({
      ...cable, items: cable.items ?? {}, length_cables: cable.length,
      getConnectedVertexes(id) {
        const row = cable.matrix?.[cable.vertexes.findIndex(vertex => vertex.id === id)] ?? [];
        return cable.vertexes.filter((vertex, i) => row[i]).map(vertex => vertex.id);
      },
    })),
    cableGeometry: { updateAll() {} }, // the ways up and down need the editor, and nothing here needs them
    CABLES_WARM_FLOOR: plan.cables_warm_floor ?? {},
    LED_STRIPS: plan.led_strips ?? {}, LINE_STRIPS: plan.line_strips ?? {}, STRIPES_LIGHT: plan.stripes_light ?? {},
    cabling: { switches_list: {} }, // only for WAGO connectors, which are not checked here
  };
  context.window = context;
  vm.createContext(context);
  for (const script of modules()) script.runInContext(context);
  const { boards, checks } = vm.runInContext('({boards, checks: boardChecks})', context);
  boards.load(plan);

  const own = value => JSON.parse(JSON.stringify(value)); // objects of another context have other prototypes
  const check = (survey, consumers) => own(checks.check(survey, consumers));
  const survey = boards.survey(), consumers = checks.drawn(), bathrooms = checks.bathrooms();
  const findings = check(survey, consumers);

  const comments = Object.values(plan.comments ?? {}).filter(({ text }) => text?.trim());
  const roomAt = point => Object.values(context.ROOMS2).find(({ polygon }) => point && polygon?.length && isPointOverPolygon(point, polygon));
  const unique = list => [...new Set(list)];
  const roomOf = ({ id_room, pc }) => context.ROOMS2[id_room] ?? roomAt(pc);
  // A comment on an elevation has the coordinates of the elevation, and one on an item may stand beside the room.
  function roomOfComment({ plan: sheet, prs, id_item, p }) {
    if (sheet === 'projections') return context.ROOMS2[prs?.room];
    return context.ITEMS[id_item] ? roomOf(context.ITEMS[id_item].props) : roomAt(p);
  }

  const rooms = Object.values(context.ROOMS2).map(room => {
    const zones = unique((room.zones ?? []).flatMap(({ name }) => named(name)));
    const inside = Object.values(context.ITEMS).filter(({ props }) => roomOf(props) === room);
    return {
      id: room.id,
      names: zones.length ? zones : named(room.name),
      items: unique(inside.flatMap(({ props }) => props.socket_group?.length ? props.socket_group.map(({ name }) => name) : [props.name]).filter(Boolean)),
      comments: comments.filter(comment => roomOfComment(comment) === room).map(({ text }) => text.trim()),
      isBathroom: bathrooms.has(room),
    };
  });
  const roomNames = new Map(rooms.map(({ id, names }) => [id, names.join(', ')]));

  const all = boards.all();
  const chains = new Map(all.flatMap(board => board.lines.map(line => [line.id, line.device ? boards.upstream(board, line.device) : []])));
  const uses = new Map(); // device → how many lines stand behind it
  for (const device of [...chains.values()].flat()) uses.set(device, (uses.get(device) ?? 0) + 1);
  const lines = own(all.flatMap(board => board.lines.map(line => {
    const cables = survey.lines.get(line.id).cables.map(({ id }) => context.CABLES_SOCKET[id]);
    const fed = cables.flatMap(({ id }) => consumers.get(id)), seen = new Set(fed.map(({ vertex }) => vertex.split('|s|')[0]));
    // Everything on the line, also what the check makes nothing of, such as a thermostat without a heating mat.
    const items = new Set(cables.flatMap(({ vertexes }) => vertexes.map(({ id }) => id.split('|s|')[0])).filter(id => !isEntry(context.ITEMS[id]?.props.name)));
    const others = [...items].filter(id => !seen.has(id)).map(id => context.ITEMS[id]?.props.name).filter(Boolean);
    return {
      id: line.id, board: board.id, title: boards.lineTitle(line),
      name: line.name.trim(),
      kinds: unique(fed.map(({ kind }) => kind)), items: unique([...fed.map(({ name }) => name), ...others]),
      rooms: unique(fed.map(({ room }) => roomNames.get(room)).filter(Boolean)),
      socketRooms: unique(fed.filter(({ kind, room }) => kind === 'socket' && room).map(({ room }) => room)),
      notes: chains.get(line.id).filter(device => uses.get(device) === 1).map( // a note on a shared device is not about one line
        ({ name, note }) => [name, note].filter(Boolean).join(': ')).filter(Boolean),
      comments: unique(comments.filter(({ id_item }) => items.has(id_item)).map(({ text }) => text.trim())),
      isFeeder: all.some(({ fed_by }) => fed_by === line.id) && !fed.length,
      isLaid: Boolean(line.laying),
      hasAfdd: Boolean(line.device) && boards.routes(board, line.device).flat().some(({ kind }) => kind === 'afdd'), // on any supply
    };
  })));

  // What a line has in a room, also a thermostat whose heating mat lies there.
  const placed = new Map();
  function inRoom(line, room) {
    if (!placed.has(room)) placed.set(room, checks.drawn(new Set([context.ROOMS2[room]])));
    return survey.lines.get(line).cables.flatMap(({ id }) => placed.get(room).get(id) ?? []).filter(({ wet }) => wet);
  }

  const key = ({ rule, board, line, device, text }) => JSON.stringify([rule, board, line, device, text]);
  const known = new Set(findings.map(key));

  function findingsIf(facts) {
    const wet = new Set([...bathrooms, ...facts.filter(({ kind }) => kind === 'bathroom').map(({ room }) => context.ROOMS2[room])]);
    const changed = new Map([...wet.size > bathrooms.size ? checks.drawn(wet) : consumers].map(([id, list]) => [id, [...list]]));
    const again = { ...survey, lines: new Map([...survey.lines].map(([id, line]) => [id, { ...line, cables: [...line.cables] }])) };
    const wetSockets = new Set(); // lines whose named socket stands in a bathroom
    const byLine = Map.groupBy(facts.filter(({ line }) => line), ({ line }) => line);
    for (const [line, own] of byLine) {
      const { cables } = again.lines.get(line), has = wanted => own.some(({ kind }) => kind === wanted);
      // A line that is not drawn yet has no section to check. 10 mm² is more than any of these rules asks for.
      if (!cables.some(({ type }) => checks.sectionOf(type))) cables.push({ id: 'not-drawn-' + line, type: 'wire_3_100', ends: [] });
      const lists = cables.filter(({ type }) => checks.sectionOf(type)).map(({ id }) => changed.get(id) ?? changed.set(id, []).get(id));
      // What a text names is drawn as a socket or as an outlet. A stove takes the place of the first one.
      const outlets = lists.flat().filter(({ kind, name }) => kind === 'socket' || OUTLETS.includes(name));
      if (has('stove')) {
        const list = lists.find(list => list.includes(outlets[0])) ?? lists[0], stove = { ...outlets[0], kind: 'stove' };
        list.splice(outlets.length ? list.indexOf(outlets[0]) : 0, outlets.length ? 1 : 0, stove);
      }
      // Anything else is added. It stands in a bathroom only if all the outlets do: otherwise nobody knows which of them it is.
      const isWet = outlets.length > 0 && outlets.every(({ wet }) => wet);
      for (const kind of ['heat', 'socket']) if (has(kind)) lists[0].push({ kind, wet: isWet, isNamed: true });
      if (isWet && has('socket')) wetSockets.add(line);
      if (has('load')) lists[0].push({ kind: 'other', wet: false });
    }
    // A stove may have a socket of its own, so a named socket alone does not mean that the line is shared.
    const isShared = line => again.lines.get(line).cables.some(({ id }) => changed.get(id)?.some(({ kind, isNamed }) => kind !== 'stove' && !isNamed));
    const isReason = ({ kind, line, room }, finding) => {
      if (!RULES[kind].includes(finding.rule)) return false;
      const isAfdd = AFDD_RULES.includes(finding.rule), hasWetSocket = wetSockets.has(finding.line);
      if (line) return line === finding.line && (kind !== 'socket' || !isAfdd || hasWetSocket);
      return inRoom(finding.line, room).some(consumer => isLight(consumer)
        || (!LIGHT_RULES.includes(finding.rule) && (!isAfdd || consumer.kind === 'socket' || (hasWetSocket && OUTLETS.includes(consumer.name)))));
    };
    return check(again, changed).filter(finding => !known.has(key(finding)) && (finding.rule !== 'stove_line' || isShared(finding.line)))
      .map(finding => ({ ...finding, because: facts.filter(fact => isReason(fact, finding)) })).filter(({ because }) => because.length);
  }

  return { boards: new Map(all.map(({ id, name }) => [id, name || 'Щит без названия'])), laying: own(boards.LAYING), rooms, lines, findings, findingsIf };
}
