// Keep the summary independent of the native filter. A branched graph is one line.
const wiringLayers = (() => {
    let frame = 0;
    const layers = {
        lights: true,
        sockets: true,
        hidden(props) {
            return (!layers.lights && (props.plan?.light || cabling.is_strip({props}))) ||
                (!layers.sockets && (props.name === 'socket_group' || props.plan?.sockets && !props.plan?.cables));
        },
        schedule() {
            if (!frame && plan === 'cables') frame = requestAnimationFrame(render);
        }
    };
    function render() {
        frame = 0;
        if (plan !== 'cables') return;
        const wires = Object.values(CABLES_SOCKET);
        const metres = value => value.toFixed(2).replace('.', ',');
        const length = wires.reduce((sum, w) => sum + w.length, 0);
        const full = wires.reduce((sum, w) => sum + w.length_cables + w.length_lifting, 0);
        document.getElementById('wiring_line_count').textContent = wires.length;
        document.getElementById('wiring_total_length').textContent = metres(length);
        document.getElementById('wiring_full_length').textContent = metres(full);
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
