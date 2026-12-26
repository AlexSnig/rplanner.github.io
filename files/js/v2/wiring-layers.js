// Keep the summary independent of the native filter. A branched graph is one line.
const wiringLayers = (() => {
    let frame = 0;
    let reserve = 0; // per cent on top of the calculated length, stored in the plan as cable_reserve
    const layers = {
        lights: true,
        sockets: true,
        hidden(props) {
            return (!layers.lights && (props.plan?.light || cabling.is_strip({props}))) ||
                (!layers.sockets && (props.name === 'socket_group' || props.plan?.sockets && !props.plan?.cables));
        },
        // The core counts one rise or drop for every device. A device in the middle of a chain needs one for
        // each cable that meets there. A cable joined to a board or a box ends there, every further one is a line of its own.
        // Only a cable whose free point lies in the symbol of a box goes on through it.
        // Returns the centimetres to add. Lamps and sockets on the ceiling need nothing.
        chainLifting(line, alongCeiling) {
            let extra = 0;
            const meetings = new Map(Object.keys(line.items).map(id => [id, line.getConnectedVertexes(id).length]));
            for (const [id, cables] of boards.reached(line)) meetings.set(id, cables);
            for (const [id, cables] of meetings) {
                const props = ITEMS[id.split('|s|')[0]]?.props;
                if (!props || cables < 2) continue;
                const onFloor = ['floor_socket', 'floor_wire'].includes(props.name);
                const height = onFloor ? 0 : global_tools[props.name]?.anchor === 'wall' && parseFloat(props.over_floor?.value);
                if (Number.isFinite(height)) extra += (cables - 1) * (alongCeiling ? params.total_height - height : height);
            }
            return extra;
        },
        get reserve() {
            return reserve;
        },
        set reserve(percent) {
            reserve = Math.min(Math.max(Number(percent) || 0, 0), 100);
            this.schedule();
        },
        withReserve: metres => metres * (1 + reserve / 100),
        saveReserve(document) {
            if (reserve) document.cable_reserve = reserve;
        },
        loadReserve(document) {
            this.reserve = document.cable_reserve;
        },
        schedule() {
            if (!frame && plan === 'cables') frame = requestAnimationFrame(render);
        }
    };
    function render() {
        frame = 0;
        if (plan !== 'cables') return;
        const wires = Object.values(CABLES_SOCKET);
        // A box put over the end of a cable changes its length, and the core does not know that they belong together.
        for (const wire of wires) wire.updateCablesLength();
        const metres = value => value.toFixed(2).replace('.', ',');
        const length = wires.reduce((sum, w) => sum + w.length, 0);
        const full = wires.reduce((sum, w) => sum + w.length_cables + w.length_lifting, 0);
        document.getElementById('wiring_line_count').textContent = wires.length;
        document.getElementById('wiring_total_length').textContent = metres(length);
        document.getElementById('wiring_full_length').textContent = metres(full);
        document.getElementById('wiring_reserve_length').textContent = metres(layers.withReserve(full));
        const field = document.getElementById('wiring_reserve');
        if (field !== document.activeElement) field.value = reserve;
        boardsUi.renderSummary();
    }
    $(function() {
        const mobileSheet = document.getElementById('compact_sheet');
        const tabs = new Map();
        for (const tab of document.querySelectorAll('#groups_navi .groups_navi_item')) {
            const key = tab.dataset.plan;
            if (!key || tabs.has(key)) continue;
            tabs.set(key, tab);
            mobileSheet.add(new Option(tab.firstChild.textContent, key));
        }
        mobileSheet.onchange = () => tabs.get(mobileSheet.value).click();
        const equipment = document.getElementById('equipment_panel');
        const toggle = document.getElementById('toggle_equipment');
        toggle.onclick = () => {
            const open = equipment.classList.toggle('expanded');
            toggle.setAttribute('aria-expanded', String(open));
        };
        new MutationObserver(() => {
            const tab = document.querySelector('#groups_navi .groups_navi_item.active');
            if (!tab) return;
            mobileSheet.value = tab.dataset.plan;
            toggle.textContent = tab.dataset.plan === 'sockets' ? 'Комплектация' : 'Группы и комплектация';
        }).observe(document.getElementById('groups_navi'), {subtree: true, attributes: true, attributeFilter: ['class']});
        const field = document.getElementById('wiring_reserve');
        field.addEventListener('change', () => {
            layers.reserve = field.value;
            field.value = reserve;
            project.localSave();
        });
        for (const key of ['lights', 'sockets']) {
            const input = document.getElementById('wiring_' + key);
            input.checked = layers[key];
            input.addEventListener('change', () => {
                layers[key] = input.checked;
                for (const item of Object.values(ITEMS)) item.paint();
                for (const strips of [LED_STRIPS, LINE_STRIPS, STRIPES_LIGHT]) strips.paint();
            });
        }
    });
    return layers;
})();
