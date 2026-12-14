// Visibility on the wiring sheet is a view preference, separate from the saved plan.
const wiringLayers = (() => {
    let lights = true;

    function showLights() {
        return plan === 'cables' && lights;
    }

    function configure(wiring) {
        // Add a terminal to the existing power tools, leaving data and earth tools alone.
        wiring.sockets.light = 1;
        for (const type of wiring.tools_power) {
            wiring.spots[type].light = 1;
            wiring.source_items[type].light = wiring.spots[type];
        }
    }

    function endpointName(item) {
        const name = item.props.name;
        // A strip vertex belongs to the light. Treating it as a cable bend would
        // let the cable eraser delete part of the strip. Keep its original item ID.
        if (item.model?.plan?.light && (name === 'electrospot_node' || cabling.lamps[name])) {
            return 'light';
        }
        return name;
    }

    function visible(name) {
        if (name === 'light') return lights;
        return !cabling_socket.sockets[name] || visibility.sockets;
    }

    function available(item) {
        if (plan !== 'cables') return false;
        const sheets = item.model.plan;
        if (sheets.light) return lights;
        return visibility.sockets && !!cabling_socket.sockets[item.props.name] &&
            !!(sheets.sockets || sheets.light_connections || sheets.warm_floor);
    }

    // Cable paths sit above walls and strips so even short segments remain
    // selectable. Keep the symbols and their hit areas above those paths.
    function placeTerminal(item) {
        if (plan !== 'cables' || item.props.name === 'electrospot_node') return;
        if (item.model.plan.light || item.model.plan.cables || cabling_socket.sockets[item.props.name]) {
            layers.trees_nodes.add(item.image);
            layers.trees_nodes.add(item.click_zone);
        }
    }

    function toggleSockets() {
        socketsSwitch.cables = visibility.sockets = !visibility.sockets;
        $('#sockets_switch').toggleClass('active', visibility.sockets);
        for (const item of items.db) {
            if (cabling_socket.sockets[item.props.name]) item.paint();
        }
    }

    $(function () {
        $('#wiring_lights, #wiring_mobile_lights').on('click', function () {
            if (plan !== 'cables') return;
            lights = !lights;
            $('#wiring_lights').attr('aria-pressed', String(lights));
            $('#wiring_mobile_lights').prop('checked', lights);
            $('#wiring_lights_switch').toggleClass('active', lights);
            for (const item of items.db) {
                if (item.model.plan.light) item.paint();
            }
            for (const strips of [led_strips, line_strips, stripes_light]) {
                if (lights) strips.draw();
                strips.paint();
            }
        });
    });

    return { showLights, configure, endpointName, visible, available, placeTerminal, toggleSockets };
})();
