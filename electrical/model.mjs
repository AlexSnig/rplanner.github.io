// The browser, local server and MCP tools share this domain model.
export const COLLECTIONS = ['floors', 'walls', 'devices', 'circuits', 'cables'];
export const STATUSES = ['planned', 'installed', 'checked'];
export const PHASES = ['L1', 'L2', 'L3', 'N', 'PE'];
export const CATALOG = [
  { id: 'socket', name: 'Розетка', symbol: '◉', color: '#34786b' },
  { id: 'switch', name: 'Вимикач', symbol: '╱', color: '#826bb4' },
  { id: 'light', name: 'Світильник', symbol: '⊗', color: '#b28537' },
  { id: 'panel', name: 'Електрощит', symbol: '▥', color: '#465f86' },
  { id: 'junction', name: 'Розподільна коробка', symbol: '⊞', color: '#627785' },
  { id: 'data', name: 'Мережева розетка', symbol: '↔', color: '#4a7c9b' },
  { id: 'appliance', name: 'Побутовий прилад', symbol: '▣', color: '#8b7257' },
  { id: 'sensor', name: 'Датчик', symbol: '◇', color: '#96768a' },
];
const fields = {
  floors: ['id', 'name', 'width', 'height', 'background'],
  walls: ['id', 'floorId', 'name', 'x1', 'y1', 'x2', 'y2', 'thickness', 'status', 'notes', 'photos'],
  devices: ['id', 'floorId', 'type', 'name', 'x', 'y', 'rotation', 'status', 'notes', 'photos'],
  circuits: ['id', 'name', 'phase', 'breakerAmps', 'notes'],
  cables: ['id', 'name', 'from', 'to', 'circuitId', 'cores', 'section', 'conductors', 'route', 'status', 'notes', 'photos'],
};
const fail = (message) => { throw new Error(message); };
const plain = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
function text(x, label, max = 240, empty = false) {
  if (typeof x !== 'string' || x.length > max || (!empty && !x.trim())) fail(`${label}: очікується текст до ${max} символів`);
}
function number(x, label, min = 0, max = 1_000_000) {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > max) fail(`${label}: число має бути від ${min} до ${max}`);
}
function keys(value, allowed, label) {
  if (!plain(value) || Object.keys(value).some((key) => !allowed.includes(key))) fail(`${label}: невідомі поля або неправильний об’єкт`);
}
function image(value) {
  if (typeof value !== 'string' || value.length > 4_000_000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(value)) fail('Потрібне зображення PNG, JPEG або WebP до 3 МБ');
}
function point(p, floor, label) {
  number(p.x, `${label}.x`, 0, floor.width);
  number(p.y, `${label}.y`, 0, floor.height);
}
export function validateProject(project) {
  if (JSON.stringify(project).length > 16_000_000) fail('Документ перевищує 16 МБ');
  keys(project, ['schemaVersion', 'id', 'name', 'units', ...COLLECTIONS], 'Проєкт');
  if (project.schemaVersion !== 1 || project.units !== 'mm') fail('Підтримується schemaVersion=1, units=mm');
  text(project.id, 'ID проєкту'); text(project.name, 'Назва проєкту');
  const ids = new Set();
  for (const collection of COLLECTIONS) {
    const items = project[collection];
    if (!Array.isArray(items) || items.length > 5000) fail(`${collection}: потрібен масив до 5000 елементів`);
    for (const item of items) {
      keys(item, fields[collection], collection);
      text(item.id, `${collection}.id`, 100);
      if (!/^[a-zA-Z0-9_-]+$/.test(item.id) || ids.has(item.id)) fail(`Некоректний або повторний ID: ${item.id}`);
      ids.add(item.id);
      text(item.name, `${item.id}.name`);
      if ('notes' in item) text(item.notes, 'Нотатки', 10000, true);
      if ('status' in item && !STATUSES.includes(item.status)) fail('Невідомий статус');
      if ('photos' in item) {
        if (!Array.isArray(item.photos) || item.photos.length > 12) fail('Максимум 12 фотографій на елемент');
        item.photos.forEach(image);
      }
    }
  }
  if (!project.floors.length) fail('Проєкт повинен містити хоча б один поверх');
  for (const floor of project.floors) {
    number(floor.width, 'Ширина поверху', 100); number(floor.height, 'Висота поверху', 100);
    if (floor.background !== null) {
      keys(floor.background, ['dataUrl', 'opacity'], 'Підкладка');
      image(floor.background.dataUrl); number(floor.background.opacity, 'Прозорість', 0, 1);
    }
  }
  const floorFor = (id) => project.floors.find((f) => f.id === id) ?? fail(`Невідомий поверх: ${id}`);
  for (const wall of project.walls) {
    const floor = floorFor(wall.floorId);
    point({ x: wall.x1, y: wall.y1 }, floor, 'Початок стіни');
    point({ x: wall.x2, y: wall.y2 }, floor, 'Кінець стіни');
    if (wall.x1 === wall.x2 && wall.y1 === wall.y2) fail('Стіна повинна мати довжину');
    number(wall.thickness, 'Товщина стіни', 10, 2000);
    if (!STATUSES.includes(wall.status)) fail('Потрібен статус стіни');
  }
  for (const device of project.devices) {
    point(device, floorFor(device.floorId), 'Обладнання');
    if (!CATALOG.some((item) => item.id === device.type)) fail(`Невідомий тип: ${device.type}`);
    number(device.rotation, 'Поворот', 0, 360);
    if (!STATUSES.includes(device.status)) fail('Потрібен статус обладнання');
  }
  for (const circuit of project.circuits) {
    if (!['L1', 'L2', 'L3'].includes(circuit.phase)) fail('Фаза кола: L1, L2 або L3');
    number(circuit.breakerAmps, 'Номінал автомата', 0.1, 1000);
  }
  for (const cable of project.cables) {
    const from = project.devices.find((d) => d.id === cable.from);
    const to = project.devices.find((d) => d.id === cable.to);
    if (!from || !to || from.id === to.id) fail(`Кабель ${cable.id}: потрібні два різні наявні пристрої`);
    if (from.floorId !== to.floorId) fail('Міжповерхові кабелі поки не підтримуються');
    if (cable.circuitId !== null && !project.circuits.some((c) => c.id === cable.circuitId)) fail('Невідоме електричне коло');
    number(cable.cores, 'Кількість жил', 1, 100);
    if (!Number.isInteger(cable.cores)) fail('Кількість жил має бути цілим числом');
    number(cable.section, 'Переріз', 0.1, 1000);
    if (!Array.isArray(cable.conductors) || cable.conductors.length > cable.cores || new Set(cable.conductors).size !== cable.conductors.length || cable.conductors.some((p) => !PHASES.includes(p))) fail('Некоректні позначення жил');
    if (!Array.isArray(cable.route) || cable.route.length > 500) fail('Некоректний маршрут кабелю');
    for (const p of cable.route) { keys(p, ['x', 'y'], 'Точка маршруту'); point(p, floorFor(from.floorId), 'Маршрут'); }
    if (!STATUSES.includes(cable.status)) fail('Потрібен статус кабелю');
  }
  return project;
}
export function newProject(name = 'Мій електроплан') {
  return { schemaVersion: 1, id: 'project-home', name, units: 'mm', floors: [{ id: 'floor-1', name: 'Перший поверх', width: 10000, height: 8000, background: null }], walls: [], devices: [], circuits: [], cables: [] };
}
function defaults(collection) {
  if (collection === 'floors') return { name: 'Новий поверх', width: 10000, height: 8000, background: null };
  if (collection === 'circuits') return { name: 'Нове коло', phase: 'L1', breakerAmps: 16, notes: '' };
  const shared = { name: 'Новий елемент', status: 'planned', notes: '', photos: [] };
  if (collection === 'walls') return { ...shared, thickness: 150 };
  if (collection === 'devices') return { ...shared, type: 'socket', rotation: 0 };
  return { ...shared, circuitId: null, cores: 3, section: 2.5, conductors: ['L1', 'N', 'PE'], route: [] };
}
export function applyCommands(project, commands) {
  if (!Array.isArray(commands) || !commands.length || commands.length > 200) fail('Потрібно від 1 до 200 команд');
  const next = structuredClone(project);
  for (const command of commands) {
    keys(command, ['op', 'collection', 'id', 'value'], 'Команда');
    if (command.op === 'project.update') {
      keys(command.value, ['name'], 'Налаштування проєкту');
      Object.assign(next, command.value); continue;
    }
    if (!COLLECTIONS.includes(command.collection)) fail('Невідома колекція');
    const items = next[command.collection];
    if (command.op === 'add') {
      keys(command.value, fields[command.collection], command.collection);
      items.push({ ...defaults(command.collection), ...command.value, id: command.value.id ?? crypto.randomUUID() });
    } else {
      const index = items.findIndex((item) => item.id === command.id);
      if (index === -1) fail(`Елемент не знайдений: ${command.id}`);
      if (command.op === 'remove') items.splice(index, 1);
      else if (command.op === 'update') {
        keys(command.value, fields[command.collection].filter((key) => key !== 'id'), command.collection);
        Object.assign(items[index], command.value);
      } else fail('Невідома операція');
    }
  }
  return validateProject(next);
}
export function diagnostics(project) {
  validateProject(project);
  return {
    valid: true,
    warnings: [
      ...project.devices.filter((d) => !project.cables.some((c) => c.from === d.id || c.to === d.id)).map((d) => ({ id: d.id, message: `${d.name}: немає з’єднань` })),
      ...project.cables.filter((c) => !c.circuitId).map((c) => ({ id: c.id, message: `${c.name}: коло не призначено` })),
    ],
    scope: 'Перевірка структури документа. Не виконує інженерного розрахунку чи перевірки електробезпеки.',
  };
}
export function demoProject() {
  const p = newProject('Квартира · приклад');
  return applyCommands(p, [
    ...[[700,700,9300,700],[9300,700,9300,7300],[9300,7300,700,7300],[700,7300,700,700],[5600,700,5600,4300],[5600,5300,5600,7300],[700,4300,3700,4300],[4700,4300,9300,4300]].map(([x1,y1,x2,y2], i) => ({ op: 'add', collection: 'walls', value: { id: `wall-${i+1}`, floorId: 'floor-1', name: `Стіна ${i+1}`, x1,y1,x2,y2,thickness:180 } })),
    { op: 'add', collection: 'circuits', value: { id: 'circuit-1', name: 'Розетки · приклад', phase: 'L1', breakerAmps: 16 } },
    ...[['panel-1','panel','Щит',850,5700],['socket-1','socket','Розетка 01',1700,850],['socket-2','socket','Розетка 02',5450,1900],['light-1','light','Світильник 01',3100,2500],['switch-1','switch','Вимикач 01',4750,4450],['socket-3','socket','Розетка 03',9150,2200],['light-2','light','Світильник 02',7400,2500]].map(([id,type,name,x,y]) => ({ op: 'add', collection: 'devices', value: { id,type,name,x,y,floorId:'floor-1' } })),
    { op:'add',collection:'cables',value:{id:'cable-1',name:'Лінія 01',from:'panel-1',to:'socket-1',circuitId:'circuit-1',route:[{x:1000,y:5700},{x:1000,y:1100},{x:1700,y:1100}]} },
    { op:'add',collection:'cables',value:{id:'cable-2',name:'Лінія 02',from:'socket-1',to:'socket-2',circuitId:'circuit-1',route:[{x:1700,y:1100},{x:5150,y:1100},{x:5150,y:1900}]} },
  ]);
}
