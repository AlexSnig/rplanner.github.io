// What the drawing does not say but its texts do. Jev answers what a name or a comment means. The rules stay in
// files/js/v2/board-checks.js: a fact from a text is put into the same check that the editor makes.
//
//   remarks have the form of board-checks.js: {level, rule, clause, board?, text, line?, room?}, and "source" = 'jev' with "p", the probability.
import { THRESHOLDS as T, clauseQuestions, lineQuestions, roomQuestions } from './questions.mjs';

const PER_REQUEST = 15; // lines or rooms: about 30 thousand tokens of the 64 thousand that one request may have
const HEAT = 'IEC 60364-5-52, табл. B.52.14', BUNDLE = 'IEC 60364-5-52, табл. B.52.17';

// How a text says a cable is laid → what may be chosen in the board. Which of the two a cavity is depends on its height.
const LAYING = { insulated_wall: ['A2'], conduit: ['B2'], cavity: ['B1', 'B2'], plaster_or_surface: ['C'] };

const portions = list => Array.from({ length: Math.ceil(list.length / PER_REQUEST) }, (_, i) => list.slice(i * PER_REQUEST, (i + 1) * PER_REQUEST));
const withKeys = (ref, questions) => Object.entries(questions).map(([id, question]) => [`${ref}.${id}`, question]);

// Nobody could judge a line or a room without any text, so Jev is not asked about it.
const hasText = ({ name, notes = [], comments, names = [], items }, isRoom) => Boolean(name || notes.length || comments.length || names.length || (isRoom && items.length));

// Exactly what is sent to TypeSafe: names of rooms and lines, notes of devices, comments and the names of catalogue items.
export function planRequests({ rooms, lines }) {
  const requests = [];
  const add = (collection, list, stateOf, questionsOf) => {
    for (const portion of portions(list)) {
      const keys = portion.map((entry, i) => [`${collection.slice(0, -1)}_${i + 1}`, entry]);
      requests.push({
        subjects: new Map(keys.map(([key, { id }]) => [key, id])),
        state: { [collection]: Object.fromEntries(keys.map(([key, entry]) => [key, stateOf(entry)])) },
        questions: Object.fromEntries(keys.flatMap(([key, entry]) => withKeys(key, questionsOf(`\`${collection}.${key}\``, entry)))),
      });
    }
  };
  add('rooms', rooms.filter(room => hasText(room, true)), ({ names, items, comments }) => ({ names, items, comments }), roomQuestions);
  add('lines', lines.filter(line => hasText(line)), ({ name, rooms, items, notes, comments }) => ({ name, rooms, items, notes, comments }), lineQuestions);
  return requests;
}

// {id of a room or a line: {question: probability or option}}
async function askAll(requests, ask) {
  const replies = await Promise.all(requests.map(ask)), said = new Map();
  replies.forEach(({ answers }, i) => {
    for (const key of Object.keys(requests[i].questions)) {
      const answer = answers[key], [subject, question] = key.split('.'), id = requests[i].subjects.get(subject);
      if (!said.has(id)) said.set(id, {});
      said.get(id)[question] = answer.type === 'choice' ? answer.choice : answer.noul;
    }
  });
  const sum = field => replies.reduce((total, reply) => total + reply[field], 0);
  return { said, model: replies[0]?.model, tokens: sum('tokens'), dollars: sum('dollars') };
}

const is = p => p >= T.YES, isOpen = p => p > T.NO && p < T.YES;
const ORDER = ['must', 'advice', 'unknown'];
const bySeverity = remarks => remarks.sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));

// Facts that the check of the editor can use: the question of questions.mjs, what is told when it is so, and what is asked when it may be so.
const FACTS = {
  stove: { question: 'stove', reason: 'По описанию питает электроплиту или варочную поверхность.', ask: 'питает ли она электроплиту или варочную поверхность? Тогда к ней есть требования.' },
  load: { question: 'other_load', reason: 'По описанию питает не только плиту.', ask: 'питает ли она что-нибудь кроме плиты? Электроплите нужна отдельная линия.' },
  heat: { question: 'heat', reason: 'По описанию питает электрический обогрев или водонагреватель.', ask: 'питает ли она электрический обогрев или водонагреватель? Тогда к ней есть требования.' },
  socket: { question: 'socket', reason: 'По описанию питает розетки.', ask: 'питает ли она розетки? Тогда к ней есть требования.' },
};

// Remarks that need no service: the check of the editor and the names that the list on the door of a board needs.
export function drawnRemarks({ findings, lines }) {
  return bySeverity([...findings, ...lines.filter(({ name, isFeeder }) => !name && !isFeeder).map(({ id, board, title }) => ({
    level: 'advice', rule: 'unnamed_line', clause: 'НАПБ А.01.001-2014 п. IV.1.16', board, line: id,
    text: `${title}: нет названия, а в щите нужна схема с пояснительными надписями.`,
  }))]);
}

// The truth table: answers of Jev → remarks.
export function judge(plan, said) {
  const remarks = [];
  const about = (id, question) => said.get(id)?.[question];
  const say = (level, rule, clause, p, text, place) => remarks.push({ level, rule, clause, text, source: 'jev', p, ...place });

  const facts = [
    ...plan.rooms.map(({ id, names }) => ({ kind: 'bathroom', room: id, p: about(id, 'bathroom'), place: { room: id }, title: names.join(', ') || 'без названия' }))
      .map(fact => ({ ...fact, reason: `Помещение «${fact.title}» похоже на ванную или душевую.`, ask: `Есть ли в помещении «${fact.title}» ванна или душ? Тогда к его линиям есть требования.` })),
    ...plan.lines.flatMap(({ id, board, title }) => Object.entries(FACTS)
      .map(([kind, { question, reason, ask }]) => ({ kind, line: id, p: about(id, question), place: { board, line: id }, reason, ask: `${title}: ${ask}` }))),
  ];
  // All that is sure goes into one check, so the order of the answers does not matter.
  const sure = facts.filter(({ p }) => is(p)), open = facts.filter(({ p }) => isOpen(p)), found = plan.findingsIf(sure);
  for (const { level, rule, clause, board, line, text, because } of found) {
    say(level, rule, clause, Math.min(...because.map(({ p }) => p)), [...because.map(({ reason }) => reason), text].join(' '), { board, line });
  }
  // An open question matters only if a remark depends on it: on its kind alone or together with the others.
  const key = ({ because, ...finding }) => JSON.stringify(finding), told = new Set(found.map(key)), clauses = new Map();
  for (const maybe of [...Map.groupBy(open, ({ kind }) => kind).values(), open]) {
    if (!maybe.length) continue;
    for (const finding of plan.findingsIf([...sure, ...maybe])) {
      if (told.has(key(finding))) continue;
      for (const fact of finding.because) if (isOpen(fact.p)) clauses.set(fact, (clauses.get(fact) ?? new Set()).add(finding.clause));
    }
  }
  for (const [{ kind, p, ask, place }, list] of clauses) say('unknown', 'ask_' + kind, [...list].filter(Boolean).join('; '), p, ask, place);

  for (const { id, names } of plan.rooms) {
    const title = names.join(', ') || 'без названия', place = { room: id };
    const bathroom = about(id, 'bathroom'), damp = about(id, 'damp');
    if (!is(bathroom) && is(damp)) say('unknown', 'damp_room', 'п. 7.27, ПУЕ:2026 п. 1.1.13', damp, `Помещение «${title}» может быть с повышенной опасностью. Если это так, его освещению нужны УЗО и двухполюсный автомат.`, place);
  }

  for (const line of plan.lines) {
    const { id, board, title } = line, place = { board, line: id };
    const fire = about(id, 'fire_safety');
    if (is(fire)) say('must', 'fire_afdd', 'п. Д.3.5', fire, `${title}: по описанию это противопожарная защита, а в её цепи УЗДП ставить нельзя.`, place);
    else if (isOpen(fire)) say('unknown', 'ask_fire', 'п. Д.3.5', fire, `${title}: это противопожарная защита? В её цепи УЗДП ставить нельзя.`, place);

    if (is(about(id, 'low_voltage'))) say('unknown', 'low_voltage', 'ПУЕ:2026 п. 1.7.69', about(id, 'low_voltage'), `${title}: в описании есть 12 или 24 В. Источником должен быть безопасный разделительный трансформатор или равноценный источник, а кабель после него нужно отделить от 230 В: проложить отдельно, в экране или в дополнительной оболочке.`, place);
    if (is(about(id, 'ev_charger'))) say('advice', 'ev_charger', 'п. И.2, И.8, И.9', about(id, 'ev_charger'), `${title}: по описанию питает зарядку электромобиля. Проверьте требования приложения И.`, place);
    if (is(about(id, 'bundled'))) say('unknown', 'bundled', `п. 8.7, ${BUNDLE}`, about(id, 'bundled'), `${title}: по описанию кабели лежат в пучке. Тогда допустимый ток меньше, а проверка автомата этого не учитывает.`, place);
    if (is(about(id, 'hot'))) say('unknown', 'hot', `п. 8.7, ${HEAT}`, about(id, 'hot'), `${title}: по описанию кабель идёт через горячее место. Тогда допустимый ток меньше, а проверка автомата этого не учитывает.`, place);
    if (is(about(id, 'combustible'))) say('unknown', 'combustible', 'НАПБ А.01.001-2014 п. IV.1.12, IV.1.17', about(id, 'combustible'), `${title}: по описанию основание горючее. Проверьте негорючую прокладку под кабелем, розетками и выключателями.`, place);
    if (is(about(id, 'laying_known')) && about(id, 'laying_other') <= T.NO) {
      const ways = LAYING[about(id, 'laying')], names = ways.map(way => `«${plan.laying[way]}»`).join(' или ');
      say('unknown', 'laying_in_text', 'п. 8.7, ПУЕ:2026 п. 3.1.32', about(id, 'laying_known'), `${title}: прокладка не выбрана, а описание похоже на ${names}. Выберите её в щите, чтобы точно проверить автомат.`, { ...place, laying: ways });
    }

    // How sure it is that sockets stand in a room of one of these kinds.
    const surest = (...kinds) => Math.max(0, ...line.socketRooms.filter(room => kinds.includes(about(room, 'kind'))).map(room => about(room, 'kind_known')));
    const mixed = Math.min(surest('living_or_bedroom'), surest('kitchen', 'corridor'));
    if (mixed >= T.COMPANION) {
      say('advice', 'mixed_rooms', 'п. 7.23', mixed, `${title}: питает розетки и жилой комнаты, и кухни или коридора. Для них рекомендуются разные линии.`, place);
    }
  }
  return bySeverity(remarks);
}

// Sends the texts of the plan to TypeSafe.
export async function checkTexts(plan, ask) {
  const { said, ...spent } = await askAll(planRequests(plan), ask);
  return { remarks: judge(plan, said), said: Object.fromEntries(said), ...spent };
}

// Compares a described design with the clauses that the search finds. Sends the description to TypeSafe.
export async function checkSituation(situation, norms, ask, limit = 25) {
  const found = norms.search(situation, limit).map(({ clause }, i) => [`clause_${i + 1}`, clause]);
  const result = { status: 'no_clauses', conflicts: [], review: [], applicable: [], tokens: 0, dollars: 0 };
  if (!found.length) return result;
  const { answers, ...spent } = await ask({
    state: { situation, clauses: Object.fromEntries(found.map(([key, { title, clause, text }]) => [key, { document: title, number: clause, text }])) },
    questions: Object.fromEntries(found.flatMap(([key]) => withKeys(key, clauseQuestions(`\`clauses.${key}\``)))),
  });
  for (const [key, clause] of found) {
    const relevant = answers[`${key}.relevant`].noul, conflict = answers[`${key}.conflict`].noul, force = answers[`${key}.force`].choice;
    if (relevant < T.MAYBE_RELEVANT || force === 'definition') continue;
    const entry = { ...clause, relevant, conflict, force };
    // Nobody breaks a recommendation or a permission, whether the index or Jev says that it is one. A shortened text proves nothing.
    // All these are left to the user.
    if (relevant >= T.RELEVANT && conflict >= T.CONFLICT && clause.verbatim && clause.kind === 'requirement' && ['requirement', 'ban'].includes(force)) result.conflicts.push(entry);
    else if (conflict >= T.MAYBE_CONFLICT) result.review.push(entry);
    else if (relevant >= T.RELEVANT) result.applicable.push(entry);
  }
  for (const list of [result.conflicts, result.review]) list.sort((a, b) => b.conflict - a.conflict);
  result.applicable.sort((a, b) => b.relevant - a.relevant);
  result.status = result.conflicts.length ? 'conflict' : result.review.length ? 'review'
    : result.applicable.length ? 'no_conflict_seen' : 'no_clauses';
  return { ...result, ...spent };
}
