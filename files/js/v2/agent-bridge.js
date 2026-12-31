// Runs agent commands in this tab. The commands themselves live in agent-commands.js.
const agentBridge = (() => {
    const STORAGE_KEY = 'agent_access';
    // Counters and logs that move while the drawing itself stays the same.
    // The core draws the outlines of the walls, "borders", anew. After an undo the old ones stay for a while.
    // "drawings" is the outline of the whole flat. After a page has opened, it can be empty until something is drawn.
    const VOLATILE = ['log_plan', 'errors', 'signals', 'session', 'version', 'is_forced', 'params', 'drawing', 'drawings', 'borders', 'borders_init', 'smeta_water_pipes'];
    // Caches inside records that the core fills in when a sheet is drawn, sometimes a moment later:
    // layouts, positions kept for dragging, the rooms on both sides of an opening and whether elevations show it, the walls along an edge and next to a wall,
    // whether a wall lies inside a room of the open sheet, which way a room turns at its corners (next to a slanting wall another way every time),
    // and points of a device that follow from its place, which the core rounds to 0.001 cm one way or the other.
    const DERIVED = ['polygons_layout', 'bak', 'pcBak', 'p1d_', 'room_l', 'room_r', 'projections', 'wall_info', 'neighbors', 'inRoom', 'corners', 'center3d', 'icon_center', 'wall_line'];
    // Drawing a room on the sheet of a finish lists the faces without it as {exist: false}, which means the same as no list.
    const FACES = ['floorMoldings', 'ceilingMoldings', 'decors', 'isolations', 'plasters', 'warms_walls'];
    // So does drawing the elevations of a room with its signs: {disable: 0} for every wall.
    const isDerived = (key, value) => DERIVED.includes(key) ||
        key === 'floor_height' && value === 0 || // the elevations write it into a door that has none
        FACES.includes(key) && !Object.values(value || {}).some(face => face?.exist) ||
        key === 'pr_signs' && !Object.values(value || {}).some(sign => Object.values(sign || {}).some(Boolean));
    // A refused edit leaves the drawing as it was, so the caller's revision stays valid.
    let rolledBack = null;
    // Numbers of the steps of the native history that agents made. The user may undo a step and make another one with
    // the same number, even with the same drawing, so every save forgets the steps that it replaces.
    const steps = new Set();
    const isAgentStep = number => steps.has(number);
    let watchedSave, watchedLoad, isOpening = false, isUsersSave = false, readAs = {};
    function watchSteps() {
        if (project.load !== watchedLoad) {
            const load = project.load;
            // The native undo and redo read a step with the core, which changes some values on the way. They are put right at once, and what else
            // the drawing looks like then is remembered, so that it is not taken for work of the user.
            project.load = watchedLoad = function(source, done, ...rest) {
                return load.call(this, source, source !== 'local' ? done : () => {
                    try {
                        if (repair(JSON.parse(storage[copy_counter]))) project.draw({rooms: 1});
                        readAs = {number: copy_counter, revision: revisionNow()};
                    } catch (error) {
                        console.error(error);
                    }
                    done?.();
                }, ...rest);
            };
        }
        if (project.localSave === watchedSave) return;
        const save = project.localSave;
        project.localSave = watchedSave = function(options) {
            // The core makes a step of the history out of an opened sheet, and a step after an undo takes "redo" away from the user.
            // Sheets open on timers. What the user changes meanwhile is saved as ever.
            const isSheet = isOpening && options?.is_change_group, saving = window.no_local_save, last = copy_counter;
            if (isOpening && !isSheet) isUsersSave = true;
            if (isSheet) window.no_local_save = true;
            try {
                return save.apply(this, arguments);
            } finally {
                if (isSheet) window.no_local_save = saving;
                if (copy_counter !== last) for (const number of steps) if (number >= copy_counter) steps.delete(number);
            }
        };
    }
    // Some menus of the core only mark the drawing as changed, and the next click on it saves. An agent does not click, so what the user
    // has done there would become a part of the agent's step.
    // Hiding a sign on the elevations does not even mark it. The mark itself can be older than an undo of the user, and saving then would only
    // take "redo" away.
    function saveUsersEdit() {
        const last = JSON.parse(storage[copy_counter] || '{}'), hidden = rooms => JSON.stringify(Object.values(rooms || {}).map(({id, pr_signs}) =>
            [id, Object.entries(pr_signs || {}).filter(([, sign]) => sign?.disabled).map(([index]) => index)]).filter(([, signs]) => signs.length));
        if (!project.need_saving && hidden(last.rooms2) === hidden(project.copy().rooms2)) return;
        const now = revisionNow();
        if (now !== revisionOfStep(copy_counter) && !(readAs.number === copy_counter && readAs.revision === now)) {
            watchSteps();
            project.localSave();
        }
        project.need_saving = 0;
    }
    let stream, tab, button, pointerDown = false, queue = Promise.resolve();

    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

    const sorted = value => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1));

    function drawingOf(document) {
        const drawing = {...document};
        for (const key of VOLATILE) delete drawing[key];
        // The PDF sorts the rooms by area, which is no edit either.
        if (drawing.rooms2) drawing.rooms2 = sorted(drawing.rooms2);
        // Places that follow from others: of a socket in its frame along the wall, and of the end of a cable at the device it is joined to.
        // The rooms before the renovation get new IDs every time they are drawn, and the devices of the original plan are in them.
        const each = (records, change) => Object.fromEntries(Object.entries(records || {}).map(([id, record]) => [id, change(record)]));
        drawing.items = each(drawing.items, item => item && {...item, ...(item.plan?.a && {id_room: undefined}),
            ...(Array.isArray(item.socket_group) && {socket_group: item.socket_group.map(({center, distance, ...post}) => post)})});
        // A column keeps the ID of a room that is gone until the next reading.
        drawing.pillars = each(drawing.pillars, pillar => pillar && {...pillar, id_room: undefined});
        drawing.cables_socket = each(drawing.cables_socket, cable => cable?.vertexes
            ? {...cable, vertexes: cable.vertexes.map(({point, ...vertex}) => vertex.type === 'node' ? {...vertex, point} : vertex)} : cable);
        return drawing;
    }

    // The revision depends on content only, so it survives a page reload. Walls that are not square to the axes
    // move by about 1e-11 cm every time they are drawn, and the core writes dimensions.display as true at first and as 1
    // later. Coordinates are cut to 0.001 cm, and 256.08 becomes 256.079 with the next reading. None of this is an edit. Other flags are not alike: the core shows a height only when over_floor.display is true, and demolishes an item only when demount is 1.
    function revisionOf(document) {
        const text = JSON.stringify(drawingOf(document), (key, value) => isDerived(key, value) ? undefined :
            key === 'dimensions' && typeof value?.display === 'boolean' ? {...value, display: Number(value.display)} :
            typeof value === 'number' ? Math.round(value * (['x', 'y'].includes(key) ? 100 : 1e6)) / 1e6 : value);
        let a = 0xdeadbeef, b = 0x41c6ce57;
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            a = Math.imul(a ^ code, 2654435761);
            b = Math.imul(b ^ code, 1597334677);
        }
        return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
    }

    function copy() {
        return JSON.parse(JSON.stringify(project.copy()));
    }

    // Reading a plan, the core turns ` into ' in comments, because its server wants that, takes any true or false of "dimensions" for "shown",
    // and switches a setting of a camera on that the user has switched off. On the sheet of elevations it counts them too early, while a room
    // lacks some of its edges, and shows the hidden ones again. Returns whether something had to be put right.
    function repair(document) {
        let isRepaired = false;
        const put = (target, key, value) => {
            if (target[key] === value) return;
            if (value === undefined) delete target[key]; else target[key] = value;
            isRepaired = true;
        };
        for (const {id, text} of Object.values(document.comments || {})) if (COMMENTS[id]) put(COMMENTS[id], 'text', text);
        for (const {id, name, dimensions, ...item} of Object.values(document.items || {})) {
            const props = ITEMS[id]?.props;
            if (!props) continue;
            if (typeof dimensions?.display === 'boolean' && props.dimensions) put(props.dimensions, 'display', Number(dimensions.display));
            if (name in cameras_sensors) for (const key of ['field_view', 'field_view_obstacle']) put(props, key, item[key]);
        }
        for (const {id, pr_signs} of Object.values(document.rooms2 || {})) {
            const signs = Object.values(pr_signs || {});
            if (!signs.some(isHidden) || !ROOMS2[id] || Object.values(ROOMS2[id].pr_signs || {}).some(isHidden)) continue;
            ROOMS2[id].pr_signs = signs.map(sign => ({...sign}));
            isRepaired = true;
        }
        return isRepaired;
    }

    // The same steps as the native undo, without changing the sheet or the view.
    const graphics = () => Object.values(layers).flatMap(layer => layer?.node ? [...layer.node.children] : []);

    // "known" are the nodes that existed before a failed command. Objects that broke while being drawn
    // are no longer reachable through the core, so their graphics are removed here.
    function restore(document, known) {
        const view = svg.viewbox();
        project.delete('partially');
        if (known) for (const node of graphics()) if (!known.has(node)) node.remove();
        project.restore(JSON.parse(JSON.stringify(document)), true);
        repair(document);
        if (Array.isArray(document.drawings)) window.drawings = document.drawings;
        manager_lining.project_update_length();
        project.draw({rooms: 1});
        svg.viewbox({x: view.x, y: view.y, width: view.width, height: view.height});
        grid.update();
    }

    // Rooms and their heights are worked out on the sheet of new walls. The core does this on every save, about
    // a second after an edit. Do it at once, or the revision given to the agent would go stale by itself.
    let standing = [], columns = [];
    // The faces of a wall ("faces" and "ends") and of a column as the core draws them, and their whole sides. Where two objects have the same face, it draws neither.
    const point = ({x, y}) => ({x, y}), linesOf = (...edges) => edges.flatMap(edge => edge || []).map(({p1, p2}) => ({p1: point(p1), p2: point(p2)}));
    const wallOf = ({id, depth, p1, p2, edges, eds}) => ({id, depth, p1: point(p1), p2: point(p2), faces: linesOf(edges?.l, edges?.r), ends: linesOf(edges?.s, edges?.e), sides: linesOf(eds?.l, eds?.r), tips: linesOf(eds?.s, eds?.e)});
    const columnOf = ({id, role, pc, edges, eds}) => ({id, role, pc: point(pc), faces: linesOf(...Object.values(edges || {})), sides: linesOf(...Object.values(eds || {}))});
    function drawWithRooms() {
        const sheet = [plan, plans];
        try {
            [plan, plans] = ['c', 'cd'];
            project.draw({for3d: 1, rooms: 1});
            // Only here the core has the pieces that stay of the walls that are demolished in part.
            standing = Object.values(WALLS).filter(wall => wall.isAvailable()).map(wall => ({...wallOf(wall), id: wall.child || wall.id, outline: (wall.polygon || []).map(point)}));
            columns = Object.values(PILLARS).filter(({role}) => ['pillar', 'gypsum'].includes(role)).map(columnOf);
        } finally {
            [plan, plans] = sheet;
        }
        project.draw({rooms: 1});
    }

    // The walls and the columns of the original plan with the faces that the core gives them on their own sheet. On the other sheets it works out only what stands
    // after the renovation, and an end that it has moved because a neighbour is demolished keeps its place in "bak". Its own steps run here on copies that are never
    // drawn, so nothing in the open plan changes.
    function originals() {
        const kept = {WALLS, PILLARS, plan, plans};
        const records = Object.values(copy().walls).filter(({plan, child}) => plan === 'a' && !child).map(wall => ({...wall, p1: point(wall.p1.bak || wall.p1), p2: point(wall.p2.bak || wall.p2)}));
        const walls = records.map(({id, plan, role, depth, p1, p2}) => Object.assign(Object.create(Wall.prototype), {id, type: 'wall', plan, role, depth, p1: new Point(p1), p2: new Point(p2), demount: 0, archive: 0, sectors: {}, holes: {}, sts: {}, eds: {}, neighbors: {}}));
        const pillars = Object.values(PILLARS).map(pillar => Object.create(pillar, {neighbors: {value: {}}})), corners = ({l1, l2, r1, r2}) => [l1, l2, r2, r1].map(point);
        try {
            [plan, plans] = ['a', 'ab'];
            window.WALLS = Object.fromEntries(walls.map(wall => [wall.id, wall]));
            window.PILLARS = Object.fromEntries(pillars.map(pillar => [pillar.id, pillar]));
            for (const step of ['calc_1', 'link_zones_to_nodes', 'calc_2', 'link_zones_to_edges', 'calc_3']) for (const wall of walls) wall[step]();
            for (const wall of walls) Object.assign(wall, {polygon: corners(wall), length: LIB.distance(wall.p1, wall.p2)});
            for (const step of ['build_pts', 'build_edges']) for (const wall of walls) wall[step]();
            for (const pillar of pillars) if (pillar.role === 'pillar') pillar.build_edges();
        } finally {
            [window.WALLS, window.PILLARS, plan, plans] = [kept.WALLS, kept.PILLARS, kept.plan, kept.plans];
        }
        return {walls: walls.map((wall, i) => ({...wallOf(wall), p1: records[i].p1, p2: records[i].p2, outline: corners(wall)})), columns: pillars.filter(({role}) => role === 'pillar').map(columnOf)};
    }

    // The elevations that the user has hidden. The core keeps them by their number in the room, and counts them only on their own sheet. When a room
    // gets another corner or another elevation, it shows all of them again. Returns the signs of these rooms and where each elevation is.
    const isHidden = sign => sign?.disabled;
    function facesOf(room) {
        const {prs, SIGNS} = room;
        Object.assign(room, {SIGNS: {clear() {}}, prs_draw_signs() {}});
        try {
            room.prs_get({force: 1});
            return room.prs.map(({p1, p2}) => ({p1: {...p1}, p2: {...p2}}));
        } finally {
            Object.assign(room, {prs, SIGNS});
            delete room.prs_draw_signs;
        }
    }
    function hiddenElevations() {
        return Object.values(ROOMS2).filter(({pr_signs}) => Object.values(pr_signs || {}).some(isHidden))
            .map(room => ({id: room.id, record: JSON.stringify(room.pr_signs), signs: Object.values(room.pr_signs).map(sign => ({...sign})), faces: facesOf(room)}));
    }
    // Hides them again after a change: the same places, or the same numbers while the elevations of a room keep their order. Returns how many are lost.
    function hideAgain(before) {
        if (!before.length) return 0;
        const rooms = Object.values(ROOMS2).map(room => ({room, faces: facesOf(room), signs: {}})), turn = (a, b) => Math.abs((LIB.lineAngle(a) - LIB.lineAngle(b) + 540) % 360 - 180);
        let lost = 0;
        for (const {id, record, signs, faces} of before) {
            if (signs.length !== faces.length) continue; // out of date: the core only has not looked yet
            const hidden = signs.flatMap((sign, i) => isHidden(sign) ? [i] : []), same = rooms.find(({room}) => room.id === id);
            let places = hidden.map(i => rooms.map(now => [now, now.faces.findIndex(face => ['p1', 'p2'].every(end => LIB.arePointsEqual(face[end], faces[i][end])))]).find(([, index]) => index >= 0));
            if (!places.every(Boolean) && same?.faces.length === faces.length && faces.every((face, i) => turn(face, same.faces[i]) < 45)) places = hidden.map(i => [same, i]);
            // Nothing has moved, so the record stays as it was to the letter: another one would be an edit, and the user could not redo any more.
            if (same?.faces.length === faces.length && places.every((place, i) => place?.[0] === same && place[1] === hidden[i])) same.record = record;
            places.forEach((place, i) => { if (place) place[0].signs[place[1]] = signs[hidden[i]]; else lost++; });
        }
        for (const {room, faces, signs, record} of rooms) {
            // Rooms can also merge, and then hidden elevations of another room come to this one.
            const own = record ? JSON.parse(record) : [], isWhole = record && Object.keys(signs).every(i => isHidden(own[i]));
            if (isWhole) room.pr_signs = own;
            else if (Object.keys(signs).length) room.pr_signs = faces.map((face, i) => signs[i] || own[i] || {disable: 0});
            else if (Object.values(room.pr_signs || {}).some(isHidden)) room.pr_signs = [];
        }
        if (plan === 'projections') project.draw({rooms: 1});
        return lost;
    }

    function assertIdle() {
        const field = document.activeElement;
        const typing = field?.matches('textarea, [contenteditable="true"], input:not([type="checkbox"]):not([type="color"])') && field.offsetParent;
        if (pointerDown || typing || window.drawing || manager_lining.get_all_lining().some(lining => lining.source_id)) {
            throw new Error('The user is in the middle of an edit in this tab. Retry in a few seconds.');
        }
        // A tool of the core has switched saving off, and an edit now would be lost, or would switch it on too early.
        if (window.no_local_save) throw new Error('The editor does not save at the moment. Retry in a few seconds. If that does not help, the user has to reload the page.');
    }

    async function settled(timeout = 10000) {
        const deadline = Date.now() + timeout;
        // The undo flag alone is not enough: the core also clears it on a 5 s timer left by an earlier undo.
        const loading = () => getComputedStyle(document.getElementById('fog')).display !== 'none';
        while (window.undo_redo_process || loading() || document.querySelector('#planner_container.plan_change')) {
            if (Date.now() > deadline) throw new Error('The editor is still switching sheets. Retry in a few seconds.');
            await pause(25);
        }
    }

    // Clicks a button of the core that opens a sheet or reads a step of the history, and waits until that is done. The core draws a sheet on a timer
    // of 50 ms. The signs that it is busy can go before that: a timer of 5 s from an earlier click clears one of them, and the end of a save the other.
    // Then a command would work on a sheet that is not drawn yet, and the core would add a step of its own. Timers keep their order, so a longer one
    // that starts after the click ends after the drawing.
    async function press(button) {
        button.click();
        await pause(60);
        await settled();
    }

    function activeSheet() {
        return rename_plan(plan) || plan;
    }

    // Steps of the native history also keep the view, and one that only opens a sheet has the same drawing as the step before it.
    const revisionOfStep = number => storage[number] ? revisionOfRecord(storage[number]) : undefined;
    // Steps have other fields than the plan, so their revisions can be compared only with each other.
    function revisionOfRecord(text) {
        const {number, viewbox, plan: sheet, plan_group: group, rooms, ...drawing} = JSON.parse(text);
        return revisionOf(drawing);
    }
    const revisionNow = () => revisionOfRecord(JSON.stringify(project.localCopy()));

    // Tells whether the user has changed the drawing meanwhile.
    async function showSheet(sheet) {
        if (activeSheet() === sheet) return false;
        const tabs = document.querySelectorAll(`#groups_navi .groups_navi_item[data-plan="${CSS.escape(sheet)}"]`);
        if (!tabs.length) {
            const sheets = [...document.querySelectorAll('#groups_navi .groups_navi_item[data-plan]')].map(({dataset, firstChild}) => [dataset.plan, firstChild.textContent.trim()]);
            const meant = sheets.find(([, title]) => title.toLowerCase() === sheet.toLowerCase());
            throw new Error(`Unknown sheet "${sheet}". ${meant ? `Use its ID, "${meant[0]}".` : `Use one of: ${[...new Set(sheets.map(([id]) => id))].join(', ')}.`}`);
        }
        // Two sheets have a visible tab that goes through "create_walls" on timers, and a hidden one that opens them.
        const isChanged = tabs.length > 1 && await showSheet('create_walls');
        const tab = tabs[tabs.length - 1];
        await settled();
        watchSteps();
        isUsersSave = false;
        isOpening = true;
        try {
            await press(tab);
        } finally {
            isOpening = false;
        }
        if (activeSheet() !== sheet) throw new Error(`The editor did not open the sheet "${sheet}".`);
        return isChanged || isUsersSave;
    }

    // The core reports problems through these functions and carries on, so collect them. The user sees the warnings of a command
    // only when it is done: "show" does that.
    async function watch(work) {
        const notices = [], failures = [], shown = [];
        const native = {show: warning.show, error: window.send_error_js, signal: window.send_warning_signals};
        warning.show = function(color, text) {
            if (typeof text === 'string') notices.push(text.replace(/<[^>]+>/g, ' ').trim());
            shown.push(arguments);
        };
        window.send_error_js = function(name, message) { failures.push(name + ': ' + message); };
        window.send_warning_signals = function(type, title, detail) { notices.push(String(title || '') + String(detail || '')); };
        try {
            return {result: await work(notices), notices, failures, show: () => shown.forEach(args => warning.show(...args))};
        } finally {
            warning.show = native.show;
            window.send_error_js = native.error;
            window.send_warning_signals = native.signal;
        }
    }

    function difference(before, after) {
        const changes = {created: {}, updated: {}, deleted: {}};
        const add = (kind, name, id) => (changes[kind][name] ||= []).push(id);
        for (const name of agentCommands.collections) {
            const old = before[name] || {}, now = after[name] || {};
            for (const id of Object.keys(now)) {
                if (!old[id]) add('created', name, id);
                else if (JSON.stringify(old[id]) !== JSON.stringify(now[id])) add('updated', name, id);
            }
            for (const id of Object.keys(old)) if (!now[id]) add('deleted', name, id);
        }
        return changes;
    }

    const CHANGED = 'The project has changed since this revision. Read it again and repeat the edit on the current state.';
    function assertCurrent(revision, document = copy()) {
        const current = revisionOf(document);
        if (revision !== current && !(rolledBack?.now === current && rolledBack.was === revision)) {
            throw new Error(CHANGED);
        }
    }

    // The native save, for a command. It counts the step before it writes it, so a failure has to be taken back, and with it what is known
    // about the steps after this one.
    async function saveStep() {
        const last = [copy_counter, copy_counter_max_value], next = storage[copy_counter + 1], own = [...steps];
        watchSteps();
        try {
            const outcome = await watch(() => project.localSave());
            if (outcome.failures.length) throw new Error('The editor failed: ' + outcome.failures.join('; '));
            steps.add(copy_counter);
            return outcome;
        } catch (error) {
            [copy_counter, copy_counter_max_value] = last;
            steps.clear();
            for (const number of own) steps.add(number);
            if (next === undefined) storage.length = Math.min(storage.length, copy_counter + 1); else storage[copy_counter + 1] = next;
            $('.footer_bar_tool.undo').toggleClass('available', copy_counter > 0);
            $('.footer_bar_tool.redo').toggleClass('available', copy_counter < copy_counter_max_value);
            throw error;
        }
    }

    function isUntouched(before, known) {
        const nodes = graphics();
        return nodes.length === known.size && nodes.every(node => known.has(node)) && JSON.stringify(copy()) === JSON.stringify(before);
    }

    // One command is one undo step. Anything that goes wrong restores the previous drawing.
    async function edit(command, args) {
        const sheet = activeSheet(), pending = project.need_saving, read = revisionOf(copy());
        assertCurrent(args.revision);
        tool_deactivate();
        if (command.sheet) {
            // The revision is no help here: some sheets tidy the drawing up when they open.
            if (await showSheet(typeof command.sheet === 'function' ? command.sheet(args, agentBridge) : command.sheet)) throw new Error(CHANGED);
            assertIdle();
            // A change of the user that is not saved yet. The core sets this flag for sheets of its own accord too.
            if (project.need_saving && !pending && revisionOf(copy()) !== read) throw new Error(CHANGED);
        }
        const before = copy(), known = new Set(graphics()), was = revisionOf(before), hidden = command.isOtherPlan ? [] : hiddenElevations();
        let outcome, after, changed, isPreview = false;
        try {
            window.no_local_save = true;
            outcome = await watch(async notices => {
                const result = await command.run(args, agentBridge, notices);
                mountingHeights.follow(); // it warns about devices above the ceiling, and the agent has to hear that too
                drawWithRooms();
                const lost = hideAgain(hidden);
                if (lost && command.keepsElevations) throw new Error(`The editor would show ${lost} of the elevations again that the user has hidden, because it would not know them any more. Change one wall at a time, together with the ends of the walls that are joined to it. If that is refused too, the user can do it in the editor.`);
                if (lost) notices.push(`${lost} of the elevations that the user has hidden are gone or shown again: their walls are not the same any more. Tell the user to check the sheet "projections".`);
                return result;
            });
            if (outcome.failures.length) throw new Error('The editor failed: ' + outcome.failures.join('; '));
            isPreview = Boolean(command.preview && args.preview);
            if (isPreview) throw new Error('This was only a preview.'); // the way back is the same as after a mistake
            after = copy();
            changed = revisionOf(after) !== was; // a record that cannot be read would stop every command after this one
            tool_deactivate();
            window.no_local_save = false;
            // A step without a change would only take "redo" away from the user.
            if (changed) {
                const {notices, show} = await saveStep(), first = outcome.show;
                outcome.notices.push(...notices);
                outcome.show = () => [first, show].forEach(shown => shown());
            }
        } catch (error) {
            let isSame = false;
            window.no_local_save = true;
            try {
                manager_lining.hide_temporary_line();
                tool_deactivate();
                // Most mistakes are found before anything has changed. Reading the plan again would only cost time then.
                if (!isUntouched(before, known)) {
                    const {failures} = await watch(() => {
                        restore(before, known);
                        drawWithRooms();
                    });
                    if (failures.length) throw new Error(failures.join('; '));
                }
                isSame = revisionOf(copy()) === was;
                project.need_saving = pending;
                if (command.preview && !isSame) throw new Error('the drawing is not the same as before'); // a preview promises that, with a mistake in it too
                window.no_local_save = false; // the user may work while the sheet is opening
                const back = revisionOf(copy());
                if (activeSheet() !== sheet && await showSheet(sheet)) isSame = false;
                if (project.need_saving && !pending && revisionOf(copy()) !== back) isSame = false; // a change that the user has not saved yet
            } catch (failure) {
                isSame = isPreview = false;
                console.error(failure);
                error.message += ` The editor could not take the change back completely (${failure.message}). Tell the user to reload the page: the last saved plan is intact.`;
            } finally {
                window.no_local_save = false;
            }
            // Forgets the warnings about the refused edit, whatever else has failed.
            await watch(() => mountingHeights.follow()).catch(console.error);
            // Opening a sheet can tidy the same drawing up.
            if (isSame) rolledBack = {was: args.revision, now: revisionOf(copy())};
            if (!isPreview) throw error;
            // With the old revision the agent has to read the plan again, if somebody has changed it meanwhile.
            return {revision: isSame ? revisionOf(copy()) : args.revision, sheet: activeSheet(), ...outcome.result, ...(outcome.notices.length && {notices: [...new Set(outcome.notices)]})};
        }
        try {
            outcome.show();
        } catch (error) {
            console.error(error); // the edit is done
        }
        command.committed?.();
        const reply = {revision: revisionOf(copy()), sheet: activeSheet(), ...difference(before, after), ...outcome.result};
        const {notices} = outcome;
        if (!changed) notices.push('Nothing has changed: the plan had these values already.');
        if (notices.length) reply.notices = [...new Set(notices)];
        return reply;
    }

    async function execute(name, args) {
        const command = agentCommands.get(name);
        if (!command) throw new Error(`This tab does not know the command "${name}". Reload the editor page.`);
        if (!window.project_loaded) throw new Error('The editor is still loading the project. Retry in a few seconds.');
        await settled();
        if (command.kind !== 'read') {
            assertIdle();
            saveUsersEdit();
        }
        if (command.kind === 'edit') return edit(command, args);
        const result = await command.run(args, agentBridge);
        return command.kind === 'view' ? {...result, revision: revisionOf(copy())} : result;
    }

    const MAX_BODY = 32 * 1024 * 1024; // as in tools/server.mjs
    async function post(answer) {
        const body = new Blob([JSON.stringify({tab, ...answer})]);
        if (body.size > MAX_BODY) throw new Error(`The answer takes ${Math.ceil(body.size / 1024 / 1024)} MB, and the server of the editor takes 32 at most. Ask the user to save a document of this size with the button of the editor.`);
        return fetch('/agent/result', {method: 'POST', headers: {'Content-Type': 'application/json'}, body});
    }

    function label(text, on) {
        button.textContent = text;
        button.setAttribute('aria-pressed', String(on));
    }

    function connect() {
        stream = new EventSource('/agent/events');
        stream.addEventListener('connected', event => {
            tab = JSON.parse(event.data).id;
            label('Агент · ' + tab, true);
        });
        stream.addEventListener('call', event => {
            const {id, command, args} = JSON.parse(event.data);
            // Commands run one at a time, in the order they arrive.
            queue = queue.then(async () => {
                label('Агент работает…', true);
                try {
                    await post({id, result: await execute(command, args)});
                } catch (error) {
                    await post({id, error: error?.message || String(error)});
                }
                if (stream) label('Агент · ' + tab, true);
            }).catch(console.error);
        });
        stream.onerror = () => label('Агент: нет связи', false);
    }

    function disconnect() {
        stream?.close();
        stream = null;
        label('Агент выключен', false);
    }

    window.addEventListener('load', watchSteps); // the core is there

    $(() => {
        if (!['127.0.0.1', 'localhost'].includes(location.hostname)) return;
        button = document.getElementById('agent_access');
        button.hidden = false;
        button.onclick = () => {
            if (stream) disconnect(); else connect();
            localStorage.setItem(STORAGE_KEY, stream ? 'on' : 'off');
        };
        for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'blur']) {
            window.addEventListener(type, () => { pointerDown = type === 'pointerdown'; }, true);
        }
        if (localStorage.getItem(STORAGE_KEY) === 'off') disconnect(); else connect();
    });

    return {copy, revisionOf, revisionOfStep, isDerived, assertCurrent, assertIdle, saveUsersEdit, isAgentStep, restore, drawWithRooms, standing: () => standing, columns: () => columns, originals, showSheet, activeSheet, press};
})();
