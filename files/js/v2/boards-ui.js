// The window with the contents of boards, their sheets as a PDF, the row «Линия» in the menu of a cable and the button on the wiring sheet.
// The data and its rules live in boards.js, the drawing of the sheets in board-diagram.js.
const boardsUi = (() => {
    let dialog, tabs, content;
    let shown = null; // ID of the open board
    let symbol = null; // ID of its symbol on the plan. The tab may show a symbol that has no board yet.
    const gone = new Set(); // IDs of boards that undo or an agent has taken from the open tab. They may come back.
    let selected = null; // ID of the device whose fields are open
    let target = null; // key of a field that the window has to show after the next drawing
    let message = '';
    let checksOpen = true;
    const opened = new Set(); // which sets of sheets are unfolded
    let timer = 0, pointerDown = false, delayed = false;

    const metres = value => value.toFixed(2).replace('.', ',') + ' м';
    const known = (value, digits, unit = '') => value === null ? '—' : value.toFixed(digits).replace('.', ',') + unit;
    const cableTitle = title => title.replace(/^Кабель (с сечением )?/, '');
    const lineIn = (board, line) => (board.name || 'Щит') + ' · ' + boards.lineTitle(line);
    const titleOf = id => {
        const {board, line} = boards.findLine(id);
        return lineIn(board, line);
    };
    const throughBox = id => titleOf(id) + ' (через коробку)';
    const isSymbol = item => boards.SYMBOLS.includes(item?.props?.name);
    const boardAt = id => boards.all().find(({item}) => item === id);

    // Names come from the user and from files, so they only ever become text nodes.
    function el(tag, {key, ...props} = {}, ...children) {
        const node = Object.assign(document.createElement(tag), props);
        if (key) node.dataset.key = key;
        node.append(...children.filter(child => child || child === 0));
        return node;
    }

    function choice(key, options, value, onpick, props) {
        const select = el('select', {key, ...props}, ...options.map(([id, title]) => new Option(title, id)));
        select.value = value ?? '';
        select.onchange = () => onpick(select.value);
        return select;
    }

    function input(key, value, onput, props) {
        const field = el('input', {key, value: value ?? '', ...props});
        field.onchange = () => {
            if (field.validity.valid) return onput(field.value.trim());
            message = 'Это значение не подходит, поэтому оставлено прежнее.';
            schedule();
        };
        return field;
    }
    const number = (key, value, onput, props) =>
        input(key, value, text => onput(text === '' ? null : Number(text)), {type: 'number', min: 0, step: 'any', ...props});
    const labelled = (title, field) => el('label', {}, el('span', {textContent: title}), field);
    const button = (key, textContent, onclick, props) => el('button', {type: 'button', key, textContent, onclick, ...props});

    // Every change here is one undo step, saved like a change of the drawing.
    function commit(work) {
        message = '';
        try {
            work();
            project.localSave();
        } catch (error) {
            message = 'Не получилось: ' + error.message;
        }
        schedule();
    }

    // Drawing the window anew under a pressed mouse button would swallow the click. A click that changed nothing draws
    // nothing either: it would throw away what is typed right after it.
    function schedule() {
        if (pointerDown) delayed = true;
        else if (!timer && dialog?.open) timer = setTimeout(render);
    }

    // Two boards of one kind in one room, or in rooms without names, are told apart by a number.
    function symbolTitle(id) {
        const title = plainTitle(id), twins = Object.keys(ITEMS).filter(other => isSymbol(ITEMS[other]) && plainTitle(other) === title);
        return twins.length > 1 ? `${title} (${twins.indexOf(id) + 1})` : title;
    }

    function plainTitle(id) {
        const {props} = ITEMS[id];
        const room = ROOMS2[props.id_room]?.zones?.map(zone => zone.name).find(name => name && name !== 'none');
        return (global_tools[props.name]?.title || props.name) + (room ? ' · ' + room : '');
    }

    // ---- the window ----

    function render() {
        timer = 0;
        if (!dialog.open) return;
        const waiting = boards.unfilled();
        const find = id => boards.all().find(board => board.id === id);
        if (shown && !find(shown)) gone.add(shown);
        const back = [...gone].filter(find);
        for (const id of back) gone.delete(id);
        // The tab stays at the same board after undo and redo, and at the same symbol when an agent makes its board.
        let board = find(back[0] ?? shown) ?? (symbol && boardAt(symbol));
        if (!board && !waiting.includes(symbol)) {
            [board] = boards.all();
            [symbol = null] = waiting;
        }
        shown = board?.id ?? null;
        if (board) symbol = board.item;
        const focus = target || (dialog.contains(document.activeElement) && document.activeElement.dataset.key);
        const scroll = content.scrollTop;
        tabs.replaceChildren(
            ...boards.all().map(({id, name}) => button('tab:' + id, name || 'Щит', () => open(id), {ariaPressed: String(id === shown)})),
            ...waiting.map(id => button('symbol:' + id, symbolTitle(id), () => open(null, id), {className: 'boards_waiting', ariaPressed: String(id === symbol), title: 'Стоит на плане, но ещё не наполнен. Этот же щит открывает пункт «Наполнение щита» в его меню на плане'})),
            button('add', '＋ Щит', () => commit(() => { create(); }))
        );
        content.replaceChildren(
            el('p', {className: 'boards_message', textContent: message, role: 'status', hidden: !message}),
            ...board ? contents(board) : [empty()]
        );
        content.scrollTop = scroll;
        if (focus) {
            const field = [...dialog.querySelectorAll('[data-key]')].find(node => node.dataset.key === focus);
            field?.focus();
            if (field?.matches('input')) field.select();
            if (target) field?.scrollIntoView({block: 'center'});
        }
        target = null;
    }

    function create(item = null) {
        // The only symbol on the plan that has no board yet is this board: without it nobody knows which cables leave the board.
        const free = boards.unfilled();
        if (item && !free.includes(item)) throw new Error('этого щита на плане уже нет.'); // an agent has deleted it
        if (!item && free.length === 1) [item] = free;
        shown = boards.setBoard({item}).id;
        selected = null;
        gone.clear();
    }

    function empty() {
        return el('p', {className: 'boards_empty'},
            symbol ? `«${symbolTitle(symbol)}» стоит на плане, но ещё не наполнен: не указаны аппараты и линии. ` : 'На плане и в проекте пока нет щитов. ',
            button('create', symbol ? 'Наполнить щит' : 'Создать щит', () => commit(() => create(symbol))));
    }

    function contents(board) {
        const survey = boards.survey(), reach = circuitCalc.reaches(survey);
        return [
            settings(board), inlet(board, reach), checks(board, survey), devices(board, survey), lines(board, survey), calculation(board, survey, reach),
            sheets(board, survey), parts(board, survey), labels(board, survey), protocol(board, survey), cables(survey)
        ];
    }

    function settings(board) {
        const {used, unknown, free, missing, unplaced} = boards.modules(board);
        const set = values => commit(() => boards.setBoard({id: board.id, ...values}));
        const symbols = Object.keys(ITEMS).filter(id => isSymbol(ITEMS[id]) && !boards.all().some(other => other !== board && other.item === id));
        const sources = boards.all().filter(other => other !== board && !boards.feeds(board.id, other.id))
            .flatMap(other => other.lines.map(line => [line.id, lineIn(other, line)]));
        const bySize = String(boards.suggestedTail(board)).replace('.', ','), isBySize = board.tail === 'auto';
        const space = `Занято ${String(used).replace('.', ',')} мод.` +
            (unknown ? ` и ещё аппаратов без указанной ширины: ${unknown}.` : '') +
            (free === null ? '' : missing ? ` Не хватает мест: ${unknown ? 'не меньше ' : ''}${String(missing).replace('.', ',')}.` : unplaced ? ` В этом порядке на рейки не помещается: ${String(unplaced).replace('.', ',')}.` : unknown ? '' : ` Свободно ${String(free).replace('.', ',')}.`);
        return el('section', {className: 'boards_settings'},
            labelled('Название', input('name', board.name, name => set({name}))),
            labelled('Щиток на плане', choice('item', [['', 'Нет на плане'], ...symbols.map(id => [id, symbolTitle(id)])], ITEMS[board.item] && board.item, item => set({item}))),
            labelled('Питание', choice('fed_by', [['', 'Ввод'], ...sources], board.fed_by, fed_by => set({fed_by}))),
            labelled('Мест, мод.', number('places', board.places, places => set({places}), {min: 1, max: 1000, step: 1})),
            labelled('В ряду, мод.', number('per_row', board.per_row, per_row => set({per_row}), {min: 1, max: 48, step: 1, placeholder: boards.perRow(board)})),
            labelled('Разводка', choice('direction', [['', `По плану (${boards.DIRECTIONS[cableGeometry.planDirection()].toLowerCase()})`], ...Object.entries(boards.DIRECTIONS)], board.direction, direction => set({direction}))),
            el('div', {className: 'boards_tail'},
                labelled('Запас в щите, м', number('tail', isBySize ? null : board.tail, tail => set({tail}), {min: 0.15, max: 5, placeholder: isBySize ? bySize + ' по размеру' : 'не указан: 0,15',
                    title: 'Сколько кабеля остаётся в щите на каждый ввод. Пустое поле = по числу мест'})),
                !isBySize && button('tail_suggest', `По размеру (${bySize} м)`, () => set({tail: null}), {title: 'Запас по числу мест в щите. Он изменится вместе с ними'})),
            el('p', {className: missing || unplaced ? 'boards_warning' : '', textContent: space}),
            el('div', {className: 'boards_actions'},
                button('pdf', 'Скачать PDF', () => savePdf(board), {disabled: !board.devices.length && !board.lines.length}),
                button('csv', 'Скачать CSV', () => window.downloadCsv(...csvOf(board))),
                button('delete', 'Удалить щит', () => {
                    if ((board.devices.length || board.lines.length) && !confirm(`Удалить «${board.name}» вместе с аппаратами и линиями? Кабели на плане останутся.`)) return;
                    commit(() => boards.remove(board.id));
                }, {className: 'boards_delete'})));
    }

    // The supply and the protection of the whole board. No drawing tells it, so it is asked for here, from the first minute of a board.
    // A board behind another one has the rest from there.
    function inlet(board, reach) {
        const set = values => commit(() => boards.setBoard({id: board.id, ...values}));
        const place = (what, choice) => commit(() => boards.protect(board.id, what, choice));
        const above = boards.findLine(board.fed_by)?.board, top = boards.aboveOf(board).at(-1), found = boards.protectionOf(board), codes = boards.codes(board);
        const loops = circuitCalc.inletOf(board, reach), supply = circuitCalc.supply(board), greatest = circuitCalc.greatestFault(board, loops);
        const pick = (field, first) => labelled(boards.SUPPLY[field].title, choice(field, [['', first], ...Object.entries(boards.SUPPLY[field].values)], board[field], value => set({[field]: value})));
        const measured = (field, title, above) => labelled(title, number(field, board[field], value => set({[field]: value}), {min: 0.01, max: 2000, placeholder: board[field] || !above ? 'измерьте' : known(above, 2)}));
        // What the board has already is a button that leads to the fields of the device.
        const standing = (what, title) => {
            const [device, ...others] = found[what];
            return labelled(title, button('protect:' + what, others.length ? `На линиях: ${others.length + 1}` : [codes.get(device.id), boards.ratings(device) || (what === 'spd' ? 'укажите тип' : 'укажите ток')].join(' '), () => {
                [selected, target] = [device.id, 'device:' + device.id];
                schedule();
            }, {className: 'boards_standing', title: 'Показать среди аппаратов'}));
        };
        const decide = what => {
            const {title, choices} = boards.PROTECTION[what], isEmpty = !boards.groupsOf(board).length;
            if (found[what].length) return standing(what, title);
            const select = choice('protect:' + what, [['', 'Не решено'], ...Object.entries(choices), ['no', 'Не ставить']], boards.isRefused(board, what) ? 'no' : '', value => place(what, value || null));
            for (const option of select.options) if (option.value === 'lines' && isEmpty) Object.assign(option, {disabled: true, text: option.text + ' (их пока нет)'});
            return labelled(title, select);
        };
        // A main breaker before the board stays there when the board has one of its own.
        const outside = (title, placeholder) => labelled(title, number('inlet', board.inlet, inlet => set({inlet}), {min: 1, max: 6300, placeholder}));
        const power = supply?.power && `Расчётная мощность ввода ${known(supply.power, 1, ' кВт')}` + (supply.current ? `, ток ${known(supply.current, 1, ' А')}${supply.phases === 3 ? ' на фазу' : ''} при cos φ ${known(supply.cos, 2)}.` : '. Укажите фазы, чтобы узнать ток.');
        return el('section', {className: 'boards_inlet'}, el('h3', {textContent: 'Ввод и защита'}),
            el('div', {className: 'boards_supply'},
                pick('earthing', above ? `Как в щите выше${boards.earthingOf(above) ? ` (${boards.earthingOf(above)})` : ''}` : 'Не указано'),
                ...above ? [] : [
                    pick('phases', 'Не указано'),
                    el('div', {className: 'boards_main'}, ...found.breaker.length ? [standing('breaker', 'Вводной автомат'), outside('Автомат до щита, А', 'если есть')] : [
                        outside('Вводной автомат, А', 'номинал'),
                        button('protect:breaker', 'Поставить в щит', () => place('breaker', board.inlet ?? null), {title: 'Автомат встанет первым, перед всеми аппаратами. Если он находится до щита, например у счётчика, укажите только номинал'})]),
                    labelled('Разрешено, кВт', number('allowed', board.allowed, allowed => set({allowed}), {min: 0.1, max: 10000})),
                    ...Object.keys(boards.PROTECTION).map(decide)
                ],
                measured('loop', 'Петля L–PE, Ом', loops.loop), measured('loop_n', 'Петля L–N, Ом', loops.loopN),
                !above && pick('dwelling', 'Не указано'),
                supply?.isHouse && labelled('Все приборы, кВт', number('declared', board.declared, declared => set({declared}), {min: 0.1, max: 10000}))),
            power ? el('p', {textContent: power}) : '',
            greatest ? el('p', {textContent: `Наибольший ток короткого замыкания у щита около ${known(Math.ceil(greatest / 100) / 10, 1, ' кА')}.`}) : '',
            el('p', {className: 'boards_hint', textContent: above ? `Фазы, вводной автомат и общую защиту задаёт «${top.name || 'Щит'}», от которого питается этот щит.`
                : 'Если вводной автомат стоит до щита, например у счётчика, укажите только его номинал. УЗИП, УЗО и УЗДП после выбора встают в щит на своё место: полюса и ток впишите в поля аппарата.'}));
    }

    // Remarks of board-checks.js about this board.
    function checks(board, survey) {
        const found = [...boardChecks.check(survey), ...circuitCalc.check(survey)].filter(remark => remark.board === board.id);
        if (!board.devices.length && !board.lines.length && !found.length) return '';
        const groups = Object.entries({must: 'Замечания', advice: 'Рекомендации', unknown: 'Не проверено'})
            .map(([level, title]) => ({level, title, remarks: found.filter(remark => remark.level === level)})).filter(({remarks}) => remarks.length);
        const details = el('details', {open: checksOpen},
            el('summary', {key: 'checks'}, el('h3', {textContent: 'Проверка по ДБН В.2.5-23:2025 и ПУЕ:2026'}),
                ' ' + (groups.map(({title, remarks}) => `${title.toLowerCase()}: ${remarks.length}`).join(', ') || 'замечаний нет')),
            ...groups.flatMap(({level, title, remarks}) => [
                el('h4', {textContent: title}),
                el('ul', {className: 'boards_' + level}, ...remarks.map(({text, clause}) => el('li', {}, text + ' ', clause && el('small', {textContent: clause}))))
            ]),
            el('p', {className: 'boards_hint', textContent: 'Проверяется только то, что внесено в щит и начерчено на плане. Если нагруженные кабели лежат пучком или в жарком месте, номинал автомата должен быть меньше.'}));
        details.ontoggle = () => { checksOpen = details.open; };
        return el('section', {className: 'boards_checks'}, details);
    }

    const kinds = () => Object.entries(boards.KINDS).map(([kind, {title}]) => [kind, title]);

    function adder(board, from, title, key = 'add:' + (from || '')) {
        const options = [['', title], ...from ? [['line', 'Линия']] : [], ...kinds().filter(([kind]) => !from || kind !== 'generator')];
        return choice(key, options, '', kind => commit(() => {
            if (kind === 'line') boards.setLine(board.id, {device: from});
            else selected = boards.setDevice(board.id, {kind, from}).id;
        }), {className: 'boards_add', ariaLabel: title});
    }

    function devices(board, survey) {
        const codes = boards.codes(board);
        const rows = boards.tree(board).flatMap(({device, depth, lines}) => {
            const {id} = device, siblings = board.devices.filter(({from}) => from === device.from);
            const indent = node => { node.style.setProperty('--depth', depth); return node; };
            const width = boards.widthOf(device);
            return [
                indent(el('div', {className: 'boards_device'},
                    button('device:' + id, boards.title(device), () => { selected = selected === id ? null : id; schedule(); }, {className: 'boards_title', ariaExpanded: String(selected === id)}),
                    device.name ? '' : el('span', {className: 'boards_code', textContent: codes.get(id)}),
                    el('span', {className: 'boards_ratings', textContent: [boards.ratings(device), device.reserve && 'II от ' + codes.get(device.reserve)].filter(Boolean).join(' · ')}),
                    el('span', {className: 'boards_width', textContent: boards.isSource(device) ? 'вне щита' : width ? String(width).replace('.', ',') + ' мод.' : 'ширина?'}),
                    button('up:' + id, '↑', () => commit(() => boards.moveDevice(id, -1)), {disabled: siblings[0] === device, ariaLabel: 'Выше'}),
                    button('down:' + id, '↓', () => commit(() => boards.moveDevice(id, 1)), {disabled: siblings.at(-1) === device, ariaLabel: 'Ниже'}),
                    device.kind === 'spd' ? el('span', {className: 'boards_add'}) : adder(board, id, '＋ Добавить'))),
                selected === id && indent(editor(board, device)),
                ...lines.map(line => indent(el('div', {className: 'boards_branch', textContent: '→ ' + [boards.lineTitle(line), ...cableParts(survey.lines.get(line.id))].join(' · ')})))
            ].filter(Boolean);
        });
        // What is added at the inlet stands beside the protection of the whole board, so the place behind it is offered first.
        const last = boards.trunkOf(board).at(-1);
        return el('section', {}, el('h3', {textContent: 'Аппараты'}), ...rows, el('div', {className: 'boards_adders'},
            last && adder(board, last.id, `＋ После ${codes.get(last.id)}`, 'add_behind'), adder(board, null, '＋ Аппарат на вводе')));
    }

    function editor(board, device) {
        const {id} = device;
        const set = values => commit(() => boards.setDevice(board.id, {id, ...values}));
        const {fields} = boards.KINDS[device.kind] || boards.KINDS.other;
        // Nothing can be fed from a surge protection device, and a generator is fed from nothing.
        const isFeeder = boards.below(board, id).size || board.lines.some(line => line.device === id);
        const options = kinds().filter(([kind]) => kind === device.kind || !(kind === 'spd' ? isFeeder : kind === 'generator' && device.from));
        const feeders = board.devices.filter(other => other !== device && other.kind !== 'spd' && !boards.below(board, id).has(other.id));
        const feederChoice = (key, first, value, other) => choice(key, [['', first], ...feeders.filter(({id}) => id !== other).map(other => [other.id, [boards.label(other), boards.ratings(other)].filter(Boolean).join(' ')])], value, id => set({[key]: id}));
        return el('div', {className: 'boards_editor'},
            labelled('Аппарат', choice('kind', boards.KINDS[device.kind] ? options : [[device.kind, device.kind], ...options], device.kind, kind => set({kind}))),
            device.kind !== 'generator' && labelled(device.kind === 'changeover' ? 'Ввод I от' : 'Питание от', feederChoice('from', 'Ввод щита', device.from, device.reserve)),
            device.kind === 'changeover' && labelled('Ввод II от', feederChoice('reserve', 'Не выбран', device.reserve, device.from)),
            ...[...fields, ...boards.isSource(device) ? [] : ['width']].map(field => {
                const {title, values, flag, max} = boards.FIELDS[field];
                if (flag) return labelled(title, el('input', {type: 'checkbox', key: field, checked: Boolean(device[field]), onchange: event => set({[field]: event.target.checked})}));
                if (values) return labelled(title, choice(field, [['', '—'], ...Object.entries(values)], device[field], value => set({[field]: value})));
                return labelled(title, number(field, device[field], value => set({[field]: value || null}), {max, placeholder: field === 'width' && boards.widthOf(device) || ''}));
            }),
            labelled('Обозначение', input('device_name', device.name, name => set({name}))),
            labelled('Примечание', input('note', device.note, note => set({note}))),
            button('remove', 'Удалить аппарат', () => commit(() => boards.remove(id)), {className: 'boards_delete'}));
    }

    const cableParts = ({types, length}) => types.length
        ? [types.map(({title, count}) => cableTitle(title) + (count > 1 ? ` (${count})` : '')).join(', '), metres(length)] : ['кабеля нет'];

    function lines(board, survey) {
        const feeders = [['', '—'], ...board.devices.filter(({kind}) => kind !== 'spd')
            .map(device => [device.id, [boards.label(device), boards.ratings(device)].filter(Boolean).join(' ')])];
        const head = ['№', 'Название', 'Аппарат', 'Прокладка', 'Разводка', 'Кабель', 'Длина', 'С запасом', ''];
        const rows = board.lines.map(line => {
            const set = values => commit(() => boards.setLine(board.id, {id: line.id, ...values}));
            const data = survey.lines.get(line.id), [types, length] = cableParts(data);
            const fed = boards.all().filter(({fed_by}) => fed_by === line.id).map(({name}) => ' → ' + name).join('');
            return [
                number('number:' + line.id, line.number, number => set({number: number ?? line.number}), {min: 1, max: 9999, step: 1, className: 'boards_number', ariaLabel: 'Номер линии'}),
                input('line:' + line.id, line.name, name => set({name}), {placeholder: 'Например, розетки кухни', ariaLabel: 'Название линии'}),
                choice('breaker:' + line.id, feeders, line.device, device => set({device}), {ariaLabel: 'Аппарат линии'}),
                choice('laying:' + line.id, [['', '—'], ...Object.entries(boards.LAYING)], line.laying, laying => set({laying}), {ariaLabel: 'Как проложен кабель'}),
                choice('direction:' + line.id, [['', 'Как в щите'], ...Object.entries(boards.DIRECTIONS)], line.direction, direction => set({direction}), {ariaLabel: 'Разводка линии'}),
                types + fed, length || '', data.types.length ? metres(wiringLayers.withReserve(data.length)) : '',
                button('drop:' + line.id, '×', () => commit(() => boards.remove(line.id)), {ariaLabel: 'Удалить линию ' + line.number, title: 'Удалить линию. Кабель на плане останется'})
            ];
        });
        return el('section', {}, el('h3', {textContent: 'Линии'}),
            rows.length ? el('div', {className: 'boards_table'}, el('table', {},
                el('thead', {}, el('tr', {}, ...head.map(textContent => el('th', {textContent})))),
                el('tbody', {}, ...rows.map(cells => el('tr', {}, ...cells.map(cell => el('td', {}, cell))))))) : '',
            button('add_line', '＋ Линия', () => commit(() => boards.setLine(board.id, {}))));
    }

    // ---- the calculation ----

    // Loads are typed in here, next to what they decide. An empty cell of a result says what is missing.
    function calculation(board, survey, reach) {
        if (!board.lines.length) return '';
        const head = ['Линия', 'Нагрузка, Вт', 'cos φ', 'Ток', 'Путь', 'Потеря', 'КЗ L–PE', 'КЗ L–N', 'Нужно автомату', 'Петля не больше', 'Автомат по нормам'];
        const consumers = boardChecks.drawn();
        const rows = circuitCalc.results(survey, reach).filter(result => result.board === board).map(result => {
            const {line, current, basis, metres: way, drop, why, fault, faultN, trip, highestLoop} = result;
            const put = values => commit(() => boards.setLine(board.id, {id: line.id, ...values}));
            return [
                boards.lineTitle(line),
                number('load:' + line.id, line.load, load => put({load}), {min: 1, max: 1000000, className: 'boards_number', ariaLabel: 'Нагрузка линии ' + line.number}),
                number('cos:' + line.id, line.cos, cos => put({cos}), {min: 0.1, max: 1, className: 'boards_number', placeholder: '1', ariaLabel: 'cos φ линии ' + line.number}),
                known(current, 1, ' А') + (basis === 'breaker' ? ' (автомат)' : ''), known(way, 1, ' м'), (drop !== null && why.length ? 'до ' : '') + known(drop, 1, ' %'),
                known(fault, 0, ' А'), known(faultN, 0, ' А'), known(trip, 0, ' А'), highestLoop === null ? '—' : highestLoop > 0 ? known(Math.floor(highestLoop * 100) / 100, 2, ' Ом') : 'линия слишком длинная',
                circuitCalc.describe(circuitCalc.choose(result, survey, reach, consumers))
            ];
        });
        return el('section', {className: 'boards_calculation'}, el('h3', {textContent: 'Расчёт линий'}),
            el('div', {className: 'boards_table'}, el('table', {},
                el('thead', {}, el('tr', {}, ...head.map(textContent => el('th', {textContent})))),
                el('tbody', {}, ...rows.map(cells => el('tr', {}, ...cells.map(cell => el('td', {}, cell))))))),
            el('p', {className: 'boards_hint', textContent: 'Пока нагрузка не указана, линия считается нагруженной на весь автомат. Путь — до самой дальней точки со всеми подъёмами, для света ещё и к выключателю. Потеря напряжения считается от ввода, для тёплых жил. Токи короткого замыкания (КЗ) — в конце линии, с запасом на нагрев жил. Автомат по нормам — наибольший номинал, который защищает кабель (ПУЭ:2026, п. 3.1.32), но не больше принятого у вас и не больше 16 А для обычных розеток. Пока прокладка не указана, берётся худшая. Характеристику решает измеренная петля: впишите её в разделе «Ввод и защита». Расчёт не заменяет измерений после монтажа.'}));
    }

    // ---- the diagram and the rail ----

    // Sets of sheets: "diagram" goes into the documents, "parts" to the shop, "labels" are cut and glued to the board, "protocol" is filled in by hand.
    const FILES = {parts: ' специфікація', labels: ' наліпки', protocol: ' вимірювання'};
    const sheetsOf = (board, set = 'diagram', survey = boards.survey()) =>
        ({parts: boardParts, labels: boardLabels, protocol: boardProtocol}[set] || boardDiagram).sheets(board, {survey, withReserve: wiringLayers.withReserve, date: new Date().toLocaleDateString('uk-UA')});

    // The drawing font comes with the PDF library. The window and pictures of a sheet need it as well.
    let font = '';
    const fontRule = () => font ||= `@font-face{font-family:${boardDiagram.FONT};src:url(data:font/ttf;base64,${new jsPDF().getFileFromVFS('Isocpeur_normal.ttf')})}`;

    function drawing(svg) {
        const holder = el('div', {className: 'boards_sheet'});
        holder.innerHTML = svg; // board-diagram.js escapes every text in it
        return holder;
    }

    function folded(board, survey, set, key, title, ...before) {
        if (!board.devices.length && !board.lines.length) return '';
        const isOpen = opened.has(set);
        if (isOpen && !document.getElementById('boards_font')) document.head.append(el('style', {id: 'boards_font', textContent: fontRule()}));
        const details = el('details', {open: isOpen},
            el('summary', {key}, el('h3', {textContent: title})),
            ...isOpen ? [...before, ...sheetsOf(board, set, survey).map(({svg}) => drawing(svg))] : []);
        details.ontoggle = () => {
            if (details.open === opened.has(set)) return;
            if (details.open) opened.add(set);
            else opened.delete(set);
            schedule();
        };
        return el('section', {className: 'boards_sheets'}, details);
    }

    const sheets = (board, survey) => folded(board, survey, 'diagram', 'sheets', 'Схема и DIN-рейка');

    const parts = (board, survey) => folded(board, survey, 'parts', 'parts', 'Спецификация щита', el('div', {className: 'boards_settings'},
        el('p', {className: 'boards_hint', textContent: 'Аппараты с артикулами Hager, гребёнки, шины N и PE на 8 и 12 отверстий, заглушки, соединители WAGO для коробок и для земли в подрозетниках, где шлейф идёт дальше. Артикул есть, только если заданы полюса, ток и характеристика, а для УЗО — ток утечки и тип.'}),
        el('div', {className: 'boards_actions'}, button('parts_pdf', 'Скачать спецификацию (PDF)', () => savePdf(board, 'parts')))));

    function labels(board, survey) {
        const set = values => commit(() => boards.setBoard({id: board.id, ...values}));
        return folded(board, survey, 'labels', 'labels', 'Наклейки, перечень линий и бирки', el('div', {className: 'boards_settings'},
            labelled('Шаг модуля, мм', number('pitch', board.pitch, pitch => set({pitch}), {min: 17, max: 18.5, step: 0.1, placeholder: boards.pitchOf(board)})),
            labelled('Высота наклейки, мм', number('label_height', board.label_height, label_height => set({label_height}), {min: 8, max: 45, step: 0.5, placeholder: boards.labelHeightOf(board)})),
            el('p', {className: 'boards_hint', textContent: 'Печатайте в масштабе 100 % («Фактический размер») и проверьте линейкой линию 100 мм внизу листа. Шаг измерьте на своих аппаратах: ширина десяти модулей, делённая на десять.'}),
            el('div', {className: 'boards_actions'}, button('labels_pdf', 'Скачать наклейки (PDF)', () => savePdf(board, 'labels')))));
    }

    const protocol = (board, survey) => folded(board, survey, 'protocol', 'protocol', 'Бланк измерений', el('div', {className: 'boards_settings'},
        el('p', {className: 'boards_hint', textContent: board.lines.length ? 'Строка на каждую линию с пустыми клетками: заполните их от руки после измерений.' : 'В щите пока нет линий.'}),
        el('div', {className: 'boards_actions'}, button('protocol_pdf', 'Скачать бланк (PDF)', () => savePdf(board, 'protocol'), {disabled: !board.lines.length}))));

    async function makePdf(board, set) {
        const points = 72 / 25.4, stage = el('div', {className: 'boards_stage'});
        dialog.append(stage);
        try {
            const pdf = new jsPDF('l', 'pt', [boardDiagram.WIDTH * points, boardDiagram.HEIGHT * points]);
            for (const [i, {svg}] of sheetsOf(board, set).entries()) {
                if (i) pdf.addPage();
                stage.replaceChildren(drawing(svg));
                await svg2pdf(stage.querySelector('svg'), pdf, {xOffset: 0, yOffset: 0, scale: points});
            }
            return {pdf, name: `${(board.name || 'Щит').replace(/[\\/:*?"<>|]/g, '-')}${FILES[set] || ''} ${new Date().toLocaleDateString('sv')}.pdf`};
        } finally {
            stage.remove();
        }
    }

    async function savePdf(board, set = 'diagram') {
        message = '';
        try {
            const {pdf, name} = await makePdf(board, set);
            pdf.save(name);
        } catch (error) {
            message = 'Не получилось сохранить PDF: ' + error.message;
        }
        schedule();
    }

    const csvOf = board => [boards.csvRows(board, boards.survey(), wiringLayers.withReserve), boards.CSV_HEADER, board.name || 'Щит'];

    // For agents: the files of the buttons "Скачать", handed over instead of being downloaded.
    async function file(board, set) {
        if (set === 'csv') return window.csvFile(...csvOf(board));
        if (!sheetsOf(board, set).length) throw new Error(NOTHING(set));
        const {pdf, name} = await makePdf(board, set);
        return {file: pdf.output('blob'), name};
    }

    const NOTHING = set => set === 'protocol' ? 'This board has no lines yet.' : 'This board has neither devices nor lines yet.';

    // A sheet as PNG for agents.
    async function picture(board, number = 1, pixels = 1600, set = 'diagram') {
        const list = sheetsOf(board, set), chosen = list[number - 1];
        if (!list.length) throw new Error(NOTHING(set));
        if (!chosen) throw new Error(`"sheet" must be a number from 1 to ${list.length}.`);
        const image = new Image();
        image.src = URL.createObjectURL(new Blob([chosen.svg.replace('>', `><style>${fontRule()}</style>`)], {type: 'image/svg+xml'}));
        try {
            await image.decode();
            const canvas = el('canvas', {width: pixels, height: Math.round(pixels * boardDiagram.HEIGHT / boardDiagram.WIDTH)});
            canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
            return {image: canvas.toDataURL('image/png').split(',')[1], sheet: number, sheets: list.map(({title}) => title)};
        } finally {
            URL.revokeObjectURL(image.src);
        }
    }

    function cables({free, conflicts}) {
        const total = free.reduce((sum, {length}) => sum + length, 0);
        return el('section', {className: 'boards_cables'},
            free.length ? el('p', {textContent: `Кабелей без линии: ${free.length} (${metres(total)}).`}) : '',
            conflicts.size ? el('p', {className: 'boards_warning', textContent: `Кабелей, у которых в распределительной коробке сходятся разные линии: ${conflicts.size}. Выберите линию каждому из них.`}) : '',
            el('p', {className: 'boards_hint', textContent: 'Чтобы привязать кабель, откройте лист «Электропроводка», нажмите на кабель правой кнопкой и выберите «Линия». Кабели после распределительной коробки подхватят её сами.'}));
    }

    function open(id = null, item = null) {
        shown = id;
        symbol = item;
        selected = null;
        gone.clear();
        show();
    }

    function show() {
        message = '';
        if (!dialog.open) {
            RESET();
            tool_deactivate();
            CABLES_SOCKET.update_length();
            dialog.showModal();
        }
        schedule();
    }

    // ---- menus on the plan ----

    function boardMenu(item) {
        const row = document.getElementById('cm-furniture--board');
        row.style.display = isSymbol(item) && (boardAt(item.props.id) || !item.props.demount) ? '' : 'none';
        row.onclick = () => open(boardAt(item.props.id)?.id, item.props.id);
    }

    function cableMenu(cable) {
        const row = document.getElementById('cm-tree--line');
        const own = cable.getClassName() === cabling_socket.class_name_obj;
        row.style.display = own ? '' : 'none';
        if (!own) return;
        const {owner, through, isBehindBox} = boards.survey(), current = owner.get(cable.id), meets = through(cable.id);
        const ends = boards.itemsOf(cable);
        const near = board => ends.includes(board.item) ? 0 : 1;
        const group = (label, options) => {
            const node = el('optgroup', {label});
            node.append(...options.map(([value, title]) => new Option(title, value)));
            return node;
        };
        const select = row.querySelector('select');
        // One line in the boxes is taken without asking. Of several the user chooses one, and it stays marked as coming through a box.
        select.replaceChildren(
            new Option(meets.length === 1 ? throughBox(meets[0]) : meets.length ? 'В коробке разные линии' : 'Без линии', ''),
            ...meets.length > 1 ? [group('Через коробку', meets.map(id => [id, throughBox(id)]))] : [],
            ...boards.all().sort((a, b) => near(a) - near(b)).map(board =>
                group(board.name || 'Щит', [...board.lines.map(line => [line.id, boards.lineTitle(line)]), ['board:' + board.id, '＋ Новая линия']])),
            ...ends.filter(id => isSymbol(ITEMS[id]) && !boardAt(id))
                .map(id => group(symbolTitle(id), [['symbol:' + id, '＋ Новый щит и линия']]))
        );
        const isTaken = current && (current.inherited || meets.length === 1 && meets[0] === current.line && isBehindBox(cable.id));
        select.value = current && !isTaken ? current.line : '';
        select.onchange = () => {
            const [kind, id] = select.value.split(':');
            commit(() => {
                if (kind === 'symbol') boards.setLine(boards.setBoard({item: id}).id, {cables: [cable.id]});
                else if (kind === 'board') boards.setLine(id, {cables: [cable.id]});
                // The line that comes through the box anyway needs no note of its own, so the cable follows its box later too.
                else boards.assign(cable.id, meets.length === 1 && meets[0] === select.value ? null : select.value || null);
            });
            RESET();
        };
    }

    // HTML for the hint shown over a cable.
    function cableNote(id) {
        if (!boards.all().length) return '';
        const {owner, conflicts, isBehindBox} = boards.survey(), line = owner.get(id)?.line;
        const text = isBehindBox(id) ? throughBox(line) : line ? titleOf(line) : conflicts.has(id) ? 'В коробке сходятся разные линии' : '';
        return text && ' ' + el('em', {textContent: text}).outerHTML;
    }

    // Called with the summary of the wiring sheet.
    function renderSummary() {
        const {free, conflicts} = boards.survey(), count = boards.all().length ? free.length + conflicts.size : 0;
        document.getElementById('wiring_free').hidden = !count;
        document.getElementById('wiring_free_count').textContent = count;
    }

    $(() => {
        dialog = document.getElementById('boards_dialog');
        tabs = document.getElementById('boards_tabs');
        content = document.getElementById('boards_content');
        boards.onchange = () => {
            schedule();
            wiringLayers.schedule();
        };
        document.getElementById('open_boards').onclick = () => open();
        document.getElementById('boards_close').onclick = () => dialog.close();
        // The core listens on the whole document: Delete there removes the selected object, a click draws.
        // Only undo and redo may pass, and only when they are not meant for the text of a field.
        const isUndo = event => (event.ctrlKey || event.metaKey) && event.code === 'KeyZ' && !event.target.matches('input:not([type="checkbox"])');
        for (const type of ['keydown', 'keyup', 'keypress']) {
            // On the root of the page: nothing in the window has the focus after a click past its fields, or when the pressed button is gone.
            document.documentElement.addEventListener(type, event => { if (dialog.open && !isUndo(event)) event.stopPropagation(); });
        }
        for (const type of ['mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel', 'touchstart', 'touchmove', 'touchend', 'paste', 'copy', 'cut']) {
            dialog.addEventListener(type, event => event.stopPropagation(), {passive: true});
        }
        dialog.addEventListener('pointerdown', () => { pointerDown = true; });
        for (const type of ['pointerup', 'pointercancel']) {
            window.addEventListener(type, () => {
                pointerDown = false;
                if (delayed) setTimeout(schedule);
                delayed = false;
            }, true);
        }
    });

    return {open, boardMenu, cableMenu, cableNote, renderSummary, picture, file};
})();
