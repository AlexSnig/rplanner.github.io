// Reads a saved plan (v: 3) without a browser. The board modules of the editor run here as they are, in a context that has
// the plan under the names the editor gives it, so a file gets the same remarks as the "Щиты" window. mcp/tests/norms.test.mjs compares them.
import { readdirSync, readFileSync } from 'node:fs';
import vm from 'node:vm';

const MODULES = new URL('../../files/js/v2/', import.meta.url);
let scripts;

function modules() {
  const catalogue = readdirSync(new URL('app/', MODULES)).find(name => name.startsWith('planner.tools'));
  return scripts ??= [`app/${catalogue}`, 'boards.js', 'board-checks.js']
    .map(path => new vm.Script(readFileSync(new URL(path, MODULES), 'utf8'), { filename: path }));
}

function distanceToSegment(point, a, b) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const along = dx || dy ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(point.x - a.x - along * dx, point.y - a.y - along * dy);
}

// LIB.isPointOverPolygon of the core: with "edge" a point within 0.5 cm of the outline counts as inside.
function isPointOverPolygon(point, polygon, edge = 1) {
  let isInside = false;
  polygon.forEach((a, i) => {
    const b = polygon.at(i - 1);
    if (a.y > point.y !== b.y > point.y && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) isInside = !isInside;
  });
  return isInside || (edge === 1 && polygon.some((a, i) => distanceToSegment(point, a, polygon.at(i - 1)) <= 0.5));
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

// Rules of board-checks.js that depend on a fact, so a fact from a text can add only these.
const RULES = {
  stove: ['stove_section', 'stove_phases', 'stove_line'],
  heat: ['heat', 'backup_heat'],
  socket: ['socket_rcd', 'no_leakage', 'backup_rcd', 'mixed_line', 'wet_rcd', 'wet_afdd', 'backup_wet_afdd'],
  bathroom: ['wet_rcd', 'wet_afdd', 'wet_light_poles', 'no_poles', 'no_leakage', 'backup_rcd', 'backup_wet_afdd', 'backup_wet_light_poles'],
};

/**
 * @returns {{boards: Map<string, string>, laying: object, rooms: object[], lines: object[], findings: object[], findingsIf: (facts: object[]) => object[]}}
 *   findings = what boardChecks.check() says about the drawing,
 *   findingsIf([{line, kind: 'stove' | 'heat' | 'socket'} | {room, kind: 'bathroom'}]) = what it adds when these facts are true too.
 */
export function openPlan(document) {
  const plan = planOf(document);
  const context = {
    LIB: { isPointOverPolygon },
    ITEMS: map(plan.items, props => ({ props, polygon: outlineOf(props) })),
    ROOMS2: plan.rooms2 ?? {},
    CABLES_SOCKET: map(plan.cables_socket, cable => ({
      ...cable, items: cable.items ?? {}, length_cables: cable.length, updateCablesLength() {},
      getConnectedVertexes(id) {
        const row = cable.matrix?.[cable.vertexes.findIndex(vertex => vertex.id === id)] ?? [];
        return cable.vertexes.filter((vertex, i) => row[i]).map(vertex => vertex.id);
      },
    })),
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

  const rooms = Object.values(context.ROOMS2).map(room => {
    const zones = unique((room.zones ?? []).flatMap(({ name }) => named(name)));
    const inside = Object.values(context.ITEMS).filter(({ props }) => (props.id_room ? props.id_room === room.id : roomAt(props.pc) === room));
    return {
      id: room.id,
      names: zones.length ? zones : named(room.name),
      items: unique(inside.flatMap(({ props }) => props.socket_group?.length ? props.socket_group.map(({ name }) => name) : [props.name]).filter(Boolean)),
      comments: comments.filter(({ p }) => roomAt(p) === room).map(({ text }) => text.trim()),
      isBathroom: bathrooms.has(room),
    };
  });
  const roomNames = new Map(rooms.map(({ id, names }) => [id, names.join(', ')]));

  const all = boards.all();
  const lines = own(all.flatMap(board => board.lines.map(line => {
    const cables = survey.lines.get(line.id).cables.map(({ id }) => context.CABLES_SOCKET[id]);
    const fed = cables.flatMap(({ id }) => consumers.get(id)), items = new Set(fed.map(({ vertex }) => vertex.split('|s|')[0]));
    const chain = line.device ? boards.upstream(board, line.device) : [];
    return {
      id: line.id, board: board.id, title: boards.lineTitle(line),
      name: line.name.trim(),
      kinds: unique(fed.map(({ kind }) => kind)), items: unique(fed.map(({ name }) => name)),
      rooms: unique(fed.map(({ room }) => roomNames.get(room)).filter(Boolean)),
      socketRooms: unique(fed.filter(({ kind, room }) => kind === 'socket' && room).map(({ room }) => room)),
      notes: chain.map(({ name, note }) => [name, note].filter(Boolean).join(': ')).filter(Boolean),
      comments: unique(comments.filter(({ id_item }) => items.has(id_item)).map(({ text }) => text.trim())),
      isFeeder: all.some(({ fed_by }) => fed_by === line.id) && !fed.length,
      isLaid: Boolean(line.laying),
      hasAfdd: Boolean(line.device) && boards.routes(board, line.device).flat().some(({ kind }) => kind === 'afdd'), // on any supply
    };
  })));

  function findingsIf(facts) {
    const wet = new Set(bathrooms);
    for (const { room, kind } of facts) if (kind === 'bathroom') wet.add(context.ROOMS2[room]);
    const changed = checks.drawn(wet), again = boards.survey();
    for (const { line, kind } of facts) {
      if (!line) continue;
      const { cables } = again.lines.get(line);
      // A line that is not drawn yet has no section to check. 10 mm² is more than any of these rules asks for.
      if (!cables.some(({ type }) => checks.sectionOf(type))) cables.push({ id: 'not-drawn-' + line, type: 'wire_3_100', ends: [] });
      const lists = cables.filter(({ type }) => checks.sectionOf(type)).map(({ id }) => changed.get(id) ?? changed.set(id, []).get(id));
      // What the text names is drawn as a socket or as a cable outlet. A stove takes the place of the first one, because it needs its own line.
      // Anything else is added. It stands in a bathroom only if all these outlets do: otherwise nobody knows which of them it is.
      const isOutlet = ({ kind, name }) => kind === 'socket' || (kind === 'other' && !/^fan/.test(name)), outlets = lists.flat().filter(isOutlet);
      if (kind === 'stove' && outlets.length) {
        const list = lists.find(list => list.includes(outlets[0]));
        list[list.indexOf(outlets[0])] = { ...outlets[0], kind };
      } else lists[0].push({ kind, wet: outlets.length > 0 && outlets.every(({ wet }) => wet) });
    }
    const key = ({ rule, board, line, device, text }) => JSON.stringify([rule, board, line, device, text]);
    const known = new Set(findings.map(key)), allowed = new Set(facts.flatMap(({ kind }) => RULES[kind]));
    return check(again, changed).filter(finding => allowed.has(finding.rule) && !known.has(key(finding)));
  }

  return { boards: new Map(all.map(({ id, name }) => [id, name || 'Щит без названия'])), laying: own(boards.LAYING), rooms, lines, findings, findingsIf };
}
