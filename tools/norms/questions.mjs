// Every question for Jev, with the thresholds. Jev only says what a text means. What the codes demand is decided in code.
// Rules for the wording: https://docs.typesafe.ai/go/how-to-build.md. After a change run smoke-test.mjs.

export const THRESHOLDS = {
  // Between NO and YES the text does not settle the question, so the user is asked.
  YES: 0.72, NO: 0.28,
  // A Choice always picks something. Below this its companion Noul says that nothing fits.
  COMPANION: 0.45,
  RELEVANT: 0.65, MAYBE_RELEVANT: 0.4,
  CONFLICT: 0.7, MAYBE_CONFLICT: 0.35,
};

const noul = (instructions, yes, no) => ({ type: 'noul', instructions, criteria: { true: yes, false: no } });
const choice = (instructions, criteria) => ({ type: 'choice', instructions, criteria });

const ROOM_KINDS = {
  kitchen: 'Kitchen, kitchen with a living or dining area, kitchenette (Кухня, Кухня-вітальня, Кухня-студія).',
  living_or_bedroom: 'Living room, bedroom, nursery, study or guest room without a cooking area (Вітальня, Спальня, Дитяча, Кабінет, Гостиная).',
  corridor: 'Hallway, entrance hall, corridor, vestibule or staircase landing (Коридор, Передпокій, Прихожая, Хол).',
  bathroom_or_toilet: 'Bathroom, shower room, washroom or toilet (Ванна, Душова, Санвузол, Туалет).',
  utility_or_storage: 'Laundry, boiler room, pantry, wardrobe, balcony, garage or workshop (Пральня, Котельня, Комора, Гардеробна, Балкон).',
};

// The norms tell two kinds of cavities apart by their height, which a text seldom gives. checker.mjs leaves that to the user.
const LAYING = {
  insulated_wall: 'Inside a thermally insulated wall, for example mineral wool in a frame wall (в утепленій стіні, в мінваті, в каркасній стіні з утеплювачем).',
  conduit: 'In a conduit or corrugated pipe, whether in a wall, in screed or above a ceiling (в гофрі під стяжкою, в трубі в штробі).',
  cavity: 'Without a conduit in an empty space of any height, for example above a suspended or stretch ceiling (за підвісною стелею без гофри).',
  plaster_or_surface: 'Without a conduit, right in plaster or masonry or clipped to the surface of a wall (під штукатуркою без гофри, відкрито по стіні).',
};

const text = ref => `the name, notes or comments of ${ref}`;

export function roomQuestions(ref, { isBathroom }) {
  return {
    ...(!isBathroom && {
      bathroom: noul(`Is ${ref} a room with a bath or a shower?`,
        'The names say it is a bathroom or a shower room, or a bath or a shower stands in it.',
        'The room is a toilet without a bath or a shower, a laundry, a kitchen, a living room, a corridor or a store room, or nothing tells what it is.'),
      damp: noul(`Is ${ref} a laundry, boiler room, sauna, cellar, open balcony or terrace?`,
        'The names or fixtures show a laundry, a drying room, a boiler room, a sauna, a cellar, an open balcony or a terrace.',
        'The room is a living room, bedroom, study, kitchen, corridor, toilet, bathroom or wardrobe, or nothing tells what it is.'),
    }),
    kind_known: noul(`Do the names, items or comments of ${ref} tell what the room is used for?`,
      'A name, a fixture or a comment shows the purpose of the room.',
      'There is no name, and nothing in the room shows its purpose.'),
    kind: choice(`Which kind of room is ${ref}?`, ROOM_KINDS),
  };
}

export function lineQuestions(ref, { kinds, isFeeder, isLaid, hasAfdd }) {
  const conditions = {
    bundled: noul(`Do ${text(ref)} say that several cables lie together in a bundle or in one duct?`,
      'The text mentions a bundle, or several cables in one duct, tray or chase (пучок кабелів, 7 кабелів у коробі).',
      'The text does not mention other cables next to this one.'),
    hot: noul(`Do ${text(ref)} say that the cable passes through a hot place?`,
      'The text mentions a sauna, a boiler room, a hot shaft, an attic heated by the sun, or a temperature above 30 °C.',
      'The text mentions no hot place. An appliance that itself gets warm is not a hot place.'),
    combustible: noul(`Do ${text(ref)} say that the cable or its devices are fixed to wood or to another combustible material?`,
      'The text mentions a wooden wall, beam, rafter or ceiling, or another combustible base (дерев’яна стіна, кроквяна стеля, горюча основа).',
      'The text names no combustible base. Wooden furniture and appliances do not count.'),
  };
  if (isFeeder) return conditions;
  return {
    ...conditions,
    ...(!kinds.includes('socket') && {
      socket: noul(`Do ${text(ref)} say that the line feeds sockets?`,
        'The text names sockets (розетка, розетки, блок розеток) or an appliance with a plug, such as a washing machine, a fridge or a TV.',
        'The line is for lighting, for a light strip, for 12 V or 24 V or for another board, or the text does not say what it feeds.'),
    }),
    ...(!kinds.includes('stove') && {
      stove: noul(`Do ${text(ref)} say that the line feeds an electric stove or cooktop?`,
        'The text names a stove, a cooking range, a cooktop or an induction hob (плита, електроплита, варильна поверхня, індукція).',
        'The text names only an oven (духовка), a microwave, a dishwasher, a kettle, kitchen sockets or other loads, or no appliance.'),
    }),
    other_load: noul(`Do ${text(ref)} name a load other than an electric stove or cooktop?`,
      'The text names an oven, sockets for other things, lighting, a water heater or another appliance, alone or next to a stove (плита і розетки, індукція + духовка).',
      'The text names only a stove or a cooktop, with or without its own socket or cable (розетка для плити), or names no load.'),
    ...(!kinds.includes('heat') && {
      heat: noul(`Do ${text(ref)} say that the line feeds electric heating or an electric water heater?`,
        'The text names a convector, underfloor heating, a heated towel rail, an electric boiler or a water heater (конвектор, тепла підлога, рушникосушка, бойлер, електрокотел).',
        'The text names lighting, sockets, a fridge, an air conditioner, a gas boiler or other loads, or no appliance.'),
    }),
    ...(hasAfdd && {
      fire_safety: noul(`Do ${text(ref)} say that the line feeds fire protection equipment?`,
        'The text names a fire alarm, smoke detectors, smoke extraction, fire pumps or evacuation lighting (пожежна сигналізація, димовидалення).',
        'The text names a burglar alarm, an intercom, Wi-Fi, ordinary lighting, sockets or appliances, or says nothing about fire protection.'),
    }),
    low_voltage: noul(`Do ${text(ref)} mention a voltage of 12 V or 24 V?`,
      'The text names 12 V, 24 V, SELV or БННН, or a transformer or a driver for such a voltage (12В, 24 В, ТР12В).',
      'The text names only 230 V or 400 V, or no voltage.'),
    ev_charger: noul(`Do ${text(ref)} say that the line feeds a charger for an electric car?`,
      'The text names a wallbox or a charging station or socket for a car (зарядка авто, електромобіль, СЗЕ).',
      'The text names garage sockets, lighting or household appliances, or no car charger.'),
    ...(!isLaid && {
      laying_known: noul(`Do ${text(ref)} say how the cable is laid?`,
        'The text names a conduit, plaster, an insulated wall, the space above a ceiling, or another way of laying.',
        'The text names only what the line feeds, the room or the size of the cable.'),
      // The board offers no such way, and a Choice would pick a wrong one.
      laying_other: noul(`Do ${text(ref)} say that the cable lies on a tray or a ladder, in the ground or in free air?`,
        'The text names a perforated tray, a cable ladder, a trench or a cable hung in the air (на лотку, на драбині, в землі, у повітрі).',
        'The text names a conduit, plaster, a wall or an empty space in a wall or above a ceiling, or does not say how the cable is laid.'),
      laying: choice(`How is the cable of ${ref} laid?`, LAYING),
    }),
  };
}

export function clauseQuestions(ref) {
  return {
    relevant: noul(`Does ${ref} set a rule for the case described in \`situation\`?`,
      'The clause states a requirement, a ban, a recommendation or an exception for the equipment, room, protection or wiring in `situation`.',
      'The clause is about other equipment, another voltage, another type of building or another topic.'),
    force: choice(`What does ${ref} do?`, {
      requirement: 'It demands something (повинно, слід, необхідно, має бути).',
      ban: 'It forbids something (забороняється, не допускається).',
      recommendation: 'It recommends something (рекомендується).',
      permission: 'It allows something or makes an exception (допускається, дозволяється).',
      definition: 'It only explains a term, a drawing or a table and sets no rule.',
    }),
    conflict: noul(`Does the design stated in \`situation\` break ${ref}?`,
      '`situation` states something that the clause forbids, or states that something the clause demands is missing.',
      '`situation` agrees with the clause, the clause is about something else, or `situation` does not state the facts that the clause is about.'),
  };
}
