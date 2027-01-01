// Heights of devices and the height of the room. The plan keeps the height of a device from the finished floor, and
// params.total_height from the slab to the ceiling: the core draws a screed inside the room, so the elevations do too.
const mountingHeights = (() => {
    const BOX_BELOW_CEILING = 30; // cm, the owner's choice of 27.12.2026
    const SPARE = 15; // cm for joining a device
    const ROOM = {min: 50, max: 999}; // cm, the limits of the core
    let above = new Set(); // devices higher than the ceiling that the user knows about

    // The core copies this to every new box. A box that is on a plan already keeps its height.
    global_tools.electric_box_wall.over_floor.from_ceiling = {distance: BOX_BELOW_CEILING};

    const HANG = ['fan', 'dome_camera', 'ptz_camera', 'cylindrical_camera', 'ceiling_camera', 'motion_sensor', 'light_sensor']; // on the ceiling, whatever the catalogue calls their place

    // The height of a device on the reveal of a window is counted from the sill, as its menu says.
    function sillUnder({props}) {
        const hole = props.slope_side && props.hole_group === 'windows' && WALLS[props.id_wall]?.holes?.[props.id_hole];
        if (!hole) return 0;
        return (Number(hole.floor_height) || 0) + (hole.type === 'windoor' ? hole.door_height - hole.window_height : 0);
    }

    // From the finished floor.
    const heightOf = item => (parseFloat(item.props.over_floor?.value) || 0) + sillUnder(item);
    const screedUnder = ({props}) => Math.max(0, ...(ROOMS2[props.id_room]?.caps || []).map(({exist, height}) => exist && Number(height) || 0));
    // From the finished floor under a device to the ceiling.
    const clearHeight = item => Number(params.total_height) - screedUnder(item);

    // Centimetres of one vertical run: from the cable under the ceiling down to the device, or from the cable on the slab, under the
    // screed, up to it. A device above the ceiling is a mistake on the plan and must not make the cable shorter.
    const rise = (item, alongCeiling) => alongCeiling ? Math.max(clearHeight(item) - heightOf(item), 0) : heightOf(item) + screedUnder(item);

    const hangsOnCeiling = ({props}) => HANG.includes(props.name) || global_tools[props.name]?.anchor === 'ceiling' && !['floor_socket', 'floor_wire'].includes(props.name);

    // From the slab, where the cable lies, down to a lamp in a suspended or stretch ceiling.
    function drop({props}) {
        const ceiling = (ROOMS2[props.id_room]?.ceilings || []).find(({exist, polygon}) => exist && polygon && LIB.isPointOverPolygon(props.pc, polygon));
        const isInner = ceiling?.complex && ceiling.polygon2?.length && LIB.isPointOverPolygon(props.pc, ceiling.polygon2);
        return Number(isInner ? ceiling.level2 : ceiling?.level) || 0;
    }

    // A cable to a wall box under the ceiling goes along the ceiling, even when the sockets are wired along the floor.
    const isBoxUnderCeiling = item => item.props.name === 'electric_box_wall' && heightOf(item) > clearHeight(item) / 2;

    // Does a whole cable lie on the ceiling because of this device, whatever its line or board says? The list for the metres is in cable-geometry.js,
    // with everything that the core draws as a lamp: a fan in a duct too.
    const ON_WALLS = ['bra', 'bra_shades', 'led_lamp', 'light_stick', 'wall_spot', 'wall_lamp', 'painting_lighting'];
    const needsCeiling = item => hangsOnCeiling(item) || isBoxUnderCeiling(item) || item.props.name === 'electric_box' || ON_WALLS.includes(item.props.name) || cabling_socket.is_lamp(item);
    // The device because of which this ready cable lies on the ceiling: a strip of light, or a box that has been put on its end, counts too.
    const ceilingEnd = cable => Object.keys(cable.items).find(id => ['lamp', 'led_strip', 'line_strip', 'strip_light'].includes(cable.items[id])) || boards.itemsOf(cable).find(id => ITEMS[id] && needsCeiling(ITEMS[id]));

    // Metres of a warm floor cable with the way up the wall: the mat lies on the floor, the thermostat hangs on the wall. The owner's
    // rule of 27.12.2026. The spare at the thermostat is the one the core adds for any device of a power cable.
    function warmFloorLength(line) {
        let extra = 0;
        for (const id of Object.keys(line.items)) {
            const item = ITEMS[id.split('|s|')[0]];
            if (item?.props.name === 'socket_group') extra += SPARE + line.getConnectedVertexes(id).length * rise(item, false);
        }
        return {full: LIB.round((line.getLength() + extra) / 100, 2), added: LIB.round(extra / 100, 2)};
    }

    // The core shows the length of a power cable under the cursor, and calls this for a warm floor cable.
    function showWarmFloorLength(line) {
        const {full, added} = warmFloorLength(line);
        $('#item_name_tooltip span').html(`${global_tools[line.type]?.title} <em>Длина ${full} м.п. в том числе подъём к терморегулятору и запас ${added} м.п.</em>`);
        $('#item_name_tooltip').addClass('active');
    }

    // over_floor.from_ceiling = {distance, height}: the device hangs at a distance from the ceiling and moves with it. "height" is the height
    // it got from that. When the height is another one now, somebody has set it by hand, and then it stays where it is.
    function settle() {
        for (const item of Object.values(ITEMS)) {
            const place = item.props?.over_floor, mark = place?.from_ceiling;
            if (!mark) continue;
            if (mark.height !== undefined && mark.height !== Number(place.value)) {
                delete place.from_ceiling;
                continue;
            }
            const height = Math.max(Math.round((clearHeight(item) - mark.distance) * 10) / 10, 0);
            if (height === mark.height) continue;
            place.value = mark.height = height;
            item.drawLegendOverFloor();
            item.paint();
        }
    }

    // Runs before every save, so it does not matter what has changed: the ceiling, the screed or the room of the device.
    function follow() {
        settle();
        warn();
        if ($('#cm-furniture').is(':visible') && selected.item?.props) fillMenu(selected.item);
    }

    // The core cuts plain windows and doors when the ceiling comes down, but leaves french windows, high sills and the threshold of a balcony door above it.
    function fitOpenings({holes}) {
        for (const hole of Object.values(holes || {})) {
            const sill = Number(hole.floor_height) || 0, limit = params.total_height - sill;
            if (hole.type === 'windoor') {
                hole.door_height = Math.min(hole.door_height, limit);
                hole.window_height = Math.min(hole.window_height, hole.door_height);
            } else if (hole.type !== 'ventHole' && hole.height > limit) {
                hole.height = Math.min(hole.height, Math.max(limit, 30)); // 30 cm is the lowest window of the core
                if (sill) hole.floor_height = Math.max(params.total_height - hole.height, 0);
            }
        }
    }

    // Boards and lamps are measured to their lower edge, sockets and boxes to the middle.
    // A board stays as high as it is when it is taken off a sheet, so this follows from the catalogue. The sheets of a frame follow from its devices.
    const ownHeight = ({props}) => {
        const sheets = props.name !== 'socket_group' && global_tools[props.name]?.plan || props.plan;
        return sheets?.cables || sheets?.light ? Number(props.self_height) || 0 : 0;
    };
    // The largest over_floor.value under the ceiling. It is negative when the device itself is too high for the room.
    const highest = item => clearHeight(item) - ownHeight(item) - sillUnder(item);
    // Centimetres above the ceiling, negative below it.
    const excess = item => heightOf(item) + ownHeight(item) - clearHeight(item);
    const aboveCeiling = () => Object.values(ITEMS).filter(item => item.props?.over_floor && excess(item) > 0);

    // Says it once for each device.
    function warn() {
        const found = aboveCeiling(), fresh = found.filter(({props}) => !above.has(props.id));
        above = new Set(found.map(({props}) => props.id));
        if (!fresh.length || !window.project_loaded) return;
        const titles = [...new Set(fresh.map(({props}) => global_tools[props.name]?.title || props.name))];
        warning.show('yellow', `Выше потолка: ${titles.slice(0, 4).join(', ')}${titles.length > 4 ? '…' : ''}. Проверьте высоту этих элементов.`, 8000);
    }

    // ---- the menus ----

    // The core calls this for "Высота потолка" in the menu of a room. It used to turn an empty field, or 270 typed while the project is in
    // millimetres, into a ceiling of 50 cm, and cut the doors and windows to it.
    function typeRoomHeight(field) {
        const typed = field.value.trim(), height = LIB.lengthInSystemUnits(LIB.inputValue(typed));
        $(field).val('');
        if (!typed) return;
        if (!(height >= ROOM.min && height <= ROOM.max)) {
            return warning.show('yellow', `Высота потолка — от ${LIB.lengthForContextmenu(ROOM.min)} до ${LIB.lengthForContextmenu(ROOM.max)} ${l10n[units] || units}. Введено: ${typed}.`, 8000);
        }
        $(field).attr('placeholder', LIB.lengthForContextmenu(height));
        project.setHeigth(height);
        project.draw({rooms: 1, save: 1});
    }

    // "Высота от потолка" in the menu of a device
    const isShown = ({props}) => global_tools[props.name]?.anchor === 'wall' && Boolean(props.over_floor) && !props.slope_side;

    // The core calls this when it opens the menu.
    function fillMenu(item) {
        $('#cm-furniture--ceiling-height--wrap').toggle(isShown(item));
        $('#cm-furniture--floor-height').attr('placeholder', LIB.lengthForContextmenu(parseFloat(item.props.over_floor?.value) || 0));
        $('#cm-furniture--ceiling-height').val('').attr('placeholder', LIB.lengthForContextmenu(Math.max(clearHeight(item) - heightOf(item), 0)));
    }

    $(() => $('#cm-furniture--ceiling-height').on('change', function() {
        const item = ITEMS[$(this).closest('.contextmenu').attr('data-item_id')] || selected.item, typed = LIB.inputValue(this.value);
        if (!item || !this.value.trim() || !(typed >= 0)) return;
        item.props.over_floor.from_ceiling = {distance: Math.min(LIB.lengthInSystemUnits(typed), clearHeight(item))};
        project.localSave();
    }));

    return {settle, follow, rise, drop, warmFloorLength, showWarmFloorLength, heightOf, clearHeight, hangsOnCeiling, isBoxUnderCeiling, needsCeiling, ceilingEnd, isShown, aboveCeiling, highest, excess, fitOpenings, typeRoomHeight, fillMenu};
})();
