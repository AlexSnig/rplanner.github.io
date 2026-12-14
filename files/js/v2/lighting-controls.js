const lightingControls = (() => {
    let selectedGroup = '';
    let selectedMember = null;
    let frame = 0;
    let overlay = null;
    const colorSample = document.createElement('canvas').getContext('2d');

    function colorFor(group) {
        if (group.color_custom) return group.color_custom;
        // The golden angle spaces consecutive group hues apart. The number survives save and undo.
        const hue = (216 + ((group.control_number || 1) - 1) * 137.508) % 360;
        colorSample.fillStyle = 'hsl(' + hue + ', 66%, 36%)';
        return colorSample.fillStyle;
    }

    function switchColor(socket, fallback) {
        if (!socket?.cables?.length) return fallback;
        if (socket.cables.length === 1) return CABLES[socket.cables[0]]?.color || fallback;
        return '#374651'; // Each key has its own colored label.
    }

    function stripColor(strip) {
        if (plan !== 'light_connections') return strip.color;
        const group = strip.props.cable_id && CABLES[strip.props.cable_id];
        if (group) return group.color;
        return strip.props.name === 'line_light' ? '#efe186' : '#5e88e3';
    }

    function paintGroupColor(group) {
        const layer = group.IMAGE.node;
        if (layer.dataset.controlColor === group.color) return;
        layer.dataset.controlColor = group.color;
        group.paint();
        const members = new Set(Object.keys(group.items).map(id => group.getItem(id)));
        for (const member of members) member?.paint();
    }

    // Reserve saved numbers first so an older, unnumbered group cannot take one.
    function fillNumbers(entries, read, write, limit = Infinity) {
        const used = new Set();
        const missing = [];
        for (const entry of entries) {
            const n = read(entry);
            if (Number.isSafeInteger(n) && n > 0 && n <= limit && !used.has(n)) used.add(n);
            else missing.push(entry);
        }
        let next = 1;
        for (const entry of missing) {
            while (used.has(next)) next++;
            if (next > limit) break;
            write(entry, next++);
        }
    }

    function prepareGroups(groups) {
        fillNumbers(groups, g => g.control_number, (group, number) => {
            group.control_number = number;
            group.defineColor();
        });
        const bySwitch = new Map();
        for (const group of groups) {
            for (const id of Object.keys(group.control_keys)) {
                if (!group.hasSwitch(id)) delete group.control_keys[id];
            }
            for (const id of group.switches) {
                if (!bySwitch.has(id)) bySwitch.set(id, []);
                bySwitch.get(id).push(group);
            }
        }
        for (const [id, connected] of bySwitch) {
            const device = socketsGroup.getSocketById(id) || cabling.get_item(id)?.props;
            const keys = device && cabling.switches_list[device.name];
            if (keys !== 2 && keys !== 3) {
                for (const group of connected) delete group.control_keys[id];
                continue;
            }
            // Older plans record the occupied keys in connection order.
            const order = device.cables || [];
            connected.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
            fillNumbers(connected, g => g.control_keys[id], (g, n) => { g.control_keys[id] = n; }, keys);
        }
    }

    function svgElement(tag, attributes) {
        const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
        return element;
    }

    function drawMarks(groups, focused, filtering) {
        const members = new Map();
        for (const group of groups) {
            paintGroupColor(group);
            const active = focused.has(group);
            group.IMAGE.node.classList.toggle('control_focused', active);
            group.IMAGE.node.classList.toggle('control_muted', filtering && !active);
            for (const vertex of group.vertexes) {
                const {id} = vertex;
                const item = group.getItem(id);
                if (!item) continue;
                const node = Object.values(vertex.sc || {})[0];
                const point = group.getPoint(item, id, node);
                if (!Number.isFinite(point?.x) || !Number.isFinite(point.y)) continue;
                if (!members.has(id)) members.set(id, {point, groups: new Set()});
                members.get(id).groups.add(group);
            }
        }
        const fragment = document.createDocumentFragment();
        const boxes = [];
        for (const [id, member] of members) {
            const {x, y} = member.point;
            const rows = Array.from(member.groups, group => {
                const key = group.control_keys[id];
                const label = (key ? 'Кл. ' + key + ' · ' : '') + 'Г' + group.control_number;
                return {group, label, key: key || 0};
            }).sort((a, b) => a.key - b.key || a.group.control_number - b.group.control_number);
            const width = Math.max(...rows.map(row => row.label.length)) * 6.5 + 12;
            const rowHeight = 15;
            const height = rows.length * rowHeight;
            const left = x + 10;
            let top = y - height - 4;
            // Keep the callouts of adjoining switches in a wall plate readable.
            let overlap;
            while ((overlap = boxes.find(b => left < b.right + 2 && left + width + 2 > b.left &&
                top < b.bottom + 2 && top + height + 2 > b.top))) top = overlap.bottom + 2;
            boxes.push({left, top, right: left + width, bottom: top + height});
            const mark = svgElement('g', {'data-control-member': id});
            mark.append(svgElement('line', {x1: x, y1: y, x2: left, y2: top + 6, stroke: '#69818b', 'stroke-width': 0.7}));
            const activeRows = rows.filter(row => focused.has(row.group));
            activeRows.forEach(({group}, index) => {
                const ring = svgElement('circle', {cx: x, cy: y, r: 9, fill: 'none', stroke: group.color, 'stroke-width': 2});
                if (activeRows.length > 1) {
                    const part = 100 / activeRows.length;
                    ring.setAttribute('pathLength', 100);
                    ring.setAttribute('stroke-dasharray', part + ' ' + (100 - part));
                    ring.setAttribute('stroke-dashoffset', -part * index);
                    ring.setAttribute('transform', 'rotate(-90 ' + x + ' ' + y + ')');
                }
                mark.append(ring);
            });
            rows.forEach(({group, label}, index) => {
                const active = focused.has(group);
                const row = svgElement('g', {'data-control-group': group.id, opacity: filtering && !active ? 0.45 : 1});
                const rowTop = top + rowHeight * index;
                row.append(svgElement('rect', {x: left, y: rowTop, width, height: rowHeight, rx: 2,
                    fill: '#fff', stroke: group.color, 'stroke-width': active ? 1.8 : 0.9}));
                row.append(svgElement('rect', {x: left + 1, y: rowTop + 1, width: active ? 4 : 3, height: rowHeight - 2, fill: group.color}));
                const text = svgElement('text', {x: left + 7, y: rowTop + 11, fill: '#233944',
                    'font-size': 10.5, 'font-family': 'sans-serif', 'font-weight': 'bold'});
                text.textContent = label;
                row.append(text);
                mark.append(row);
            });
            fragment.append(mark);
        }
        if (!overlay || !overlay.isConnected) {
            overlay = svgElement('g', {id: 'light_control_marks', 'pointer-events': 'none', 'aria-hidden': 'true'});
            document.getElementById('main_svg').append(overlay);
        }
        overlay.replaceChildren(fragment);
    }

    // Two groups on one switch trade places when the requested key is taken.
    function assignKey(group, switchId, key) {
        const other = Object.values(CABLES).find(g => g !== group && g.control_keys[switchId] === key);
        if (other) other.control_keys[switchId] = group.control_keys[switchId];
        group.control_keys[switchId] = key;
    }

    function keySelectors(group) {
        const container = document.getElementById('light_control_keys');
        container.replaceChildren();
        if (!group) return;
        for (const [id, key] of Object.entries(group.control_keys)) {
            const socket = socketsGroup.getSocketById(id);
            const count = socket && cabling.switches_list[socket.name];
            if (!count) continue;
            const label = document.createElement('label');
            const select = document.createElement('select');
            label.textContent = group.switches.length > 1 ?
                'Выключатель ' + (group.switches.indexOf(id) + 1) : 'Клавиша';
            for (let i = 1; i <= count; i++) select.add(new Option(String(i), String(i)));
            select.value = key;
            select.onchange = () => {
                assignKey(group, id, Number(select.value));
                project.localSave();
            };
            label.append(select);
            container.append(label);
        }
    }

    function updatePanel(groups, focused) {
        const select = document.getElementById('light_control_group');
        const choices = [['', 'Все группы']];
        let value = selectedGroup;
        if (selectedMember) {
            if (focused.length === 1) value = focused[0].id;
            else {
                choices.push(['@member', selectedMember.isSwitch ? 'Выбранный выключатель' : 'Выбранный светильник']);
                value = '@member';
            }
        }
        for (const group of groups) {
            choices.push([group.id, 'Группа ' + group.control_number + (group.switches.length ? '' : ' · без выключателя')]);
        }
        if (choices.length !== select.length || choices.some(([id, title], i) =>
            select.options[i].value !== id || select.options[i].text !== title)) {
            select.replaceChildren(...choices.map(([id, title]) => new Option(title, id)));
        }
        select.value = value;
        select.hidden = !groups.length;
        let message = groups.length ? 'Нажмите на выключатель или светильник, чтобы увидеть его группу.' : 'Связей пока нет.';
        if (focused.length) {
            const switches = new Set(), lights = new Set();
            for (const group of focused) {
                for (const [id, type] of Object.entries(group.items)) {
                    if (type === 'switch') switches.add(id);
                    else if (group.hasLamp(id)) lights.add(id);
                }
            }
            message = 'Выключателей ' + switches.size + ' · Светильников ' + lights.size;
        } else if (selectedMember) {
            message = selectedMember.isSwitch ? 'У этого выключателя нет привязанных светильников.' : 'Этот светильник пока без выключателя.';
        }
        const status = document.getElementById('light_control_status');
        if (status.textContent !== message) status.textContent = message;
        const chosen = focused.length === 1 ? focused[0] : null;
        keySelectors(chosen);
        document.getElementById('light_control_color_row').hidden = !chosen;
        if (chosen) {
            const picker = document.getElementById('light_control_color');
            if (picker.value !== chosen.color) picker.value = chosen.color;
        }
        document.getElementById('start_light_binding').textContent = chosen ?
            'Добавить светильник в Г' + chosen.control_number : 'Привязать освещение';
        document.getElementById('light_binding_instruction').textContent = cabling.binding_group ?
            'Нажмите на светильник, который нужно добавить в эту группу.' :
            'Нажмите на выключатель, затем на светильник. Для управления из нескольких мест привяжите каждый выключатель к тому же светильнику. Новая группа занимает свободную клавишу.';
    }

    function render() {
        frame = 0;
        if (plan !== 'light_connections') {
            if (overlay) overlay.remove();
            overlay = null;
            selectedGroup = '';
            selectedMember = null;
            return;
        }
        const groups = Object.values(CABLES);
        const ordered = groups.slice().sort((a, b) => a.control_number - b.control_number);
        if (selectedGroup && !groups.some(g => g.id === selectedGroup)) selectedGroup = '';
        if (selectedMember && !(selectedMember.isSwitch ? socketsGroup.getSocketById(selectedMember.id) : cabling.get_item(selectedMember.id))) selectedMember = null;
        const focused = ordered.filter(g => selectedMember ? g.items[selectedMember.id] : g.id === selectedGroup);
        drawMarks(ordered, new Set(focused), Boolean(selectedGroup || selectedMember));
        updatePanel(ordered, focused);
    }

    function schedule() {
        if (!frame && (plan === 'light_connections' || overlay)) frame = requestAnimationFrame(render);
    }

    function inspectItem(item, event) {
        let id = item.props.id;
        const isSwitch = item.props.name === 'socket_group';
        if (isSwitch) {
            id = item.selected_socket_group || socketsGroup.getIdSocketByPoint(LIB.point(event.clientX, event.clientY, 'svg'), item);
            const socket = id && socketsGroup.getSocketById(id, item);
            if (!socket || !cabling.switches_list[socket.name]) return;
        } else {
            const stripId = item.props.led_strip_id || item.props.line_strip_id || item.props.strip_light_id;
            if (stripId) id = stripId;
            else if (!cabling.is_lamp(item) && !cabling.is_strip(item)) return;
        }
        selectedMember = {id, isSwitch};
        selectedGroup = '';
        schedule();
        return true;
    }

    function inspectDrawing(event) {
        if (plan !== 'light_connections' || tool !== 'none' || event.which !== 1) return;
        const tag = event.target.closest('[data-control-group]');
        if (tag) {
            selectedGroup = tag.getAttribute('data-control-group');
            selectedMember = null;
            schedule();
            return;
        }
        // A connection's hit area can cover the symbol at either end.
        const hitZones = new Map(Object.values(ITEMS).map(item => [item.click_zone.node, item]));
        for (const strips of [LED_STRIPS, LINE_STRIPS, STRIPES_LIGHT]) {
            for (const strip of Object.values(strips)) hitZones.set(strip.IMAGE.node, strip);
        }
        for (const node of document.elementsFromPoint(event.clientX, event.clientY)) {
            if (node.id === 'main_svg') break;
            const item = hitZones.get(node) || hitZones.get(node.parentNode);
            if (item && inspectItem(item, event)) return;
        }
    }

    function startBinding() {
        const group = CABLES[document.getElementById('light_control_group').value];
        tool_deactivate();
        $('#plannertool_cable').trigger('click');
        selectedMember = null;
        selectedGroup = group ? group.id : '';
        if (group) {
            // Continue from a fixture so the native tool retains the group and its switch key.
            const vertex = group.vertexes.find(v => group.hasLamp(v.id));
            if (vertex) {
                const id = vertex.id;
                const fixture = group.getItem(id);
                const stripNode = Object.values(vertex.sc || {})[0] || fixture.vertexes?.[0]?.id;
                cabling.mousedown(fixture, id, stripNode);
                if (cabling.source_id === id) cabling.binding_group = group.id;
            }
        }
        schedule();
    }

    function acceptsFixture(groupId, item, warn) {
        let message;
        if (!cabling.is_lamp(item) && !cabling.is_strip(item)) message = 'Выберите светильник.';
        else if (item.props.cable_id && item.props.cable_id !== groupId) message = 'Светильник уже входит в другую группу.';
        if (warn && message) warning.show('yellow', message, 3000);
        return !message;
    }

    $(function() {
        $(document).on('click', '#main_svg', inspectDrawing);
        $('#show_light_controls').on('click', () => $('.groups_navi_item[data-plan="light_connections"]').first().trigger('click'));
        $('#start_light_binding').on('click', startBinding);
        $('#plannertool_cable').on('click', schedule);
        $('#finish_light_binding').on('click', () => { tool_deactivate(); schedule(); });
        $('#light_control_color').on('change', function() {
            const group = CABLES[document.getElementById('light_control_group').value];
            if (group && group.color !== this.value) {
                group.setCustomColor(this.value);
                project.localSave();
            }
        });
        $('#light_control_group').on('change', function() {
            if (cabling.binding_group) tool_deactivate();
            selectedGroup = this.value;
            selectedMember = null;
            schedule();
        });
    });
    return {prepareGroups, assignKey, schedule, acceptsFixture, colorFor, switchColor, stripColor};
})();
