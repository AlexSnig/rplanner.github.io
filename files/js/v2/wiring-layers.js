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
        // Returns the centimetres to add. Lamps and sockets on the ceiling need only what a suspended ceiling hangs below the slab.
        chainLifting(line, alongCeiling) {
            let extra = 0;
            const meetings = new Map(Object.keys(line.items).map(id => [id, line.getConnectedVertexes(id).length]));
            for (const [id, cables] of boards.reached(line)) meetings.set(id, cables);
            for (const [id, cables] of meetings) {
                const props = ITEMS[id.split('|s|')[0]]?.props;
                if (props && mountingHeights.hangsOnCeiling(ITEMS[props.id])) extra += cables * mountingHeights.drop(ITEMS[props.id]);
                if (!props || cables < 2) continue;
                const onFloor = ['floor_socket', 'floor_wire'].includes(props.name);
                const hasHeight = global_tools[props.name]?.anchor === 'wall' && Number.isFinite(parseFloat(props.over_floor?.value));
                if (onFloor || hasHeight) extra += (cables - 1) * mountingHeights.rise(ITEMS[props.id], alongCeiling);
            }
            return extra;
        },
        // The core knows a cable laid inside a wall: one with bends in the thickness of the wall between two devices. It goes straight from
        // the height of one to the height of the other. In a longer chain the same is true for every such stretch, so this returns the
        // centimetres that were counted up to the ceiling or down to the floor for nothing.
        savedInWall(line, alongCeiling) {
            const {pairs} = stretchesInWall(line);
            return pairs.reduce((saved, [first, last]) => saved + mountingHeights.rise(first, alongCeiling) + mountingHeights.rise(last, alongCeiling) - Math.abs(aboveSlab(first) - aboveSlab(last)), 0);
        },
        // Such a cable has no way along the floor or the ceiling, so it is the same whichever of them the board says.
        staysInWall: line => stretchesInWall(line).isWhole || !is_empty(line.horizontalInstallationInWall()),
        // Does the cable join these two devices and nothing else? The core measured a longer one from the first to the second and lost the rest.
        joinsOnlyTwo(line) {
            const isLoose = ({id, type, point}) => type === 'node' ? line.getConnectedVertexes(id).length !== 2 && !boards.placeOf(id, type, point) : !ITEMS[id.split('|s|')[0]];
            return boards.itemsOf(line).filter(id => ITEMS[id]).length === 2 && !line.vertexes.some(isLoose);
        },
        isOneWall: (first, last) => isOneWall(first, last),
        // Is there a door, a window at the height of the cable, or a place without a wall on the way along the wall from one device to the other?
        isBlocked(first, last) {
            const ends = [first, last].map(({props}) => props.projection);
            return ends.every(Boolean) && !isInsideWalls(ends, [first, last].map(heightOf));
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
    const {heightOf} = mountingHeights, aboveSlab = item => mountingHeights.rise(item, false); // the screed is not the same in every room
    const facesOf = ({l1, l2, r1, r2}) => [LIB.l(l1, l2), LIB.l(r1, r2)];
    const isInWall = point => Object.values(WALLS).some(wall => LIB.isPointOverPolygon(point, [wall.l1, wall.l2, wall.r2, wall.r1]) || facesOf(wall).some(face => LIB.isPointOnLine(point, face)));

    // Do both devices hang on one wall? A partition that ends on a wall divides it in two on the plan, but not for a cable.
    // The stretches of a cable that lie in a wall between two devices, as pairs of these devices. isWhole = there is nothing else.
    function stretchesInWall(line) {
        const vertexes = new Map(line.vertexes.map(vertex => [vertex.id, vertex])), pairs = [];
        const deviceAt = id => {
            const {type, point} = vertexes.get(id);
            return ITEMS[type === 'node' ? boards.placeOf(id, type, point) : id.split('|s|')[0]];
        };
        let others = 0;
        for (const start of vertexes.keys()) {
            const first = deviceAt(start);
            if (!first) continue;
            for (let next of line.getConnectedVertexes(start)) {
                const bends = [];
                let from = start;
                while (!deviceAt(next) && vertexes.get(next).type === 'node') {
                    bends.push(vertexes.get(next).point);
                    const further = line.getConnectedVertexes(next).filter(id => id !== from);
                    if (further.length !== 1) break; // the cable ends or branches here
                    [from, next] = [next, further[0]];
                }
                const last = deviceAt(next);
                const isInside = last && bends.length && bends.every(isInWall) && (isOneWall(first, last) ? !layers.isBlocked(first, last) : turnsInWalls(first, last, bends));
                if (!isInside) others++;
                else if (start < next) pairs.push([first, last]);
            }
        }
        return {pairs, isWhole: pairs.length > 0 && !others};
    }

    // The catalogue puts a camera on a wall too, but its cable ends at the ceiling.
    const areOnWalls = (...items) => items.every(item => global_tools[item.props.name]?.anchor === 'wall' && !mountingHeights.hangsOnCeiling(item));

    // Does this way lie in walls that stand and are high enough, with no door and no window at the height of the cable?
    function isInsideWalls(way, heights) {
        const SLACK = 1, STEP = 2, low = Math.min(...heights), high = Math.max(...heights); // cm
        const walls = Object.values(WALLS).filter(({archive, demount}) => Number(archive) !== 1 && Number(demount) !== 1).map(({p1, p2, depth, height, child, holes, sectors, l1, l2, r1, r2}) => {
            const length = LIB.distance(p1, p2) || 1, openings = [], gaps = [];
            for (const {type, height, door_height, floor_height, demount, p1d, width} of Object.values(holes || {})) {
                const sill = Number(floor_height) || 0, stretch = [p1d - width / 2, p1d + width / 2];
                if (demount) gaps.push(stretch); // until it is filled, nothing is there
                else if (type !== 'ventHole' && low < sill + Number(height ?? door_height) && high > sill) openings.push(stretch); // a balcony block has a door and a window instead of a height
            }
            // On the sheet of the demolition the wall is still whole and only marked. On later ones pieces stand for it, but the core forgets how high they are.
            for (const {p1d, width} of Object.values(sectors || {})) gaps.push([p1d - width / 2, p1d + width / 2]);
            return {p1, length, openings, gaps, height: Number(WALLS[child]?.height ?? height), outline: [l1, l2, r2, r1], side: depth / 2 + SLACK, along: {x: (p2.x - p1.x) / length, y: (p2.y - p1.y) / length}};
        }).filter(({height}) => !(height < low)); // into a low partition the cable comes down before it, or goes up behind it
        const isFree = ({x, y}) => {
            let isInside = false;
            for (const {p1, length, outline, side, along, openings, gaps} of walls) {
                const place = (x - p1.x) * along.x + (y - p1.y) * along.y, isBeside = Math.abs((x - p1.x) * along.y - (y - p1.y) * along.x) <= side, isAt = ([from, to]) => place > from && place < to;
                // The outer half of a corner is beyond the ends of both axes, but inside the outlines of the walls.
                if (!(isBeside && place >= -SLACK && place <= length + SLACK) && !LIB.isPointOverPolygon({x, y}, outline)) continue;
                if (openings.some(isAt)) return false;
                isInside ||= !gaps.some(isAt); // a new wall may stand in the gap
            }
            return isInside;
        };
        return way.slice(1).every((to, i) => {
            const from = way[i], steps = Math.ceil(LIB.distance(from, to) / STEP) || 1;
            return Array.from({length: steps + 1}, (_, n) => n / steps).every(t => isFree({x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t}));
        });
    }

    // Does the cable go from a device on one wall to a device on another one round the corners between them? One that cuts a corner through the room does not.
    function turnsInWalls(first, last, bends) {
        const ends = [first, last].map(({props}) => props.projection);
        return areOnWalls(first, last) && ends.every(Boolean) && isInsideWalls([ends[0], ...bends, ends[1]], [first, last].map(heightOf));
    }

    function isOneWall(first, last) {
        if (!areOnWalls(first, last)) return false;
        const [one, other] = [first.props, last.props];
        if (one.id_wall && one.id_wall === other.id_wall) return true;
        const face = one.projection && other.projection && Object.values(WALLS).flatMap(facesOf).find(face => LIB.isPointOnLine(one.projection, face));
        return Boolean(face) && LIB.isPointOnLine(other.projection, LIB.bigLine(face, 1e3));
    }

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
        const warm = Object.values(CABLES_WARM_FLOOR).reduce((sum, line) => sum + mountingHeights.warmFloorLength(line).full, 0);
        document.getElementById('wiring_warm_floor').hidden = !warm;
        document.getElementById('wiring_warm_floor_length').textContent = metres(warm);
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
