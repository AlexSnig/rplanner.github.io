// Prints the plan in Ukrainian: all sheets as one PDF, or the sheet on the screen through the print window of the browser.
//
// The core builds the PDF in print3(): the drawing of every sheet that is not empty, its name, its legend and the wall elevations.
// It then hands the file to a server of its authors to shrink. There is none here, so it used to send the same piece for ever
// and to leave the page covered. Now the file is saved as it is.
const planPrint = (() => {
    const {say} = printLanguage;

    function saveFile(file, name) {
        const link = Object.assign(document.createElement('a'), {href: URL.createObjectURL(file), download: name.replace(/^Plan #\S* /, 'План ')});
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    }
    window.saveAs ||= saveFile; // the core calls it, but its library is not on the page

    const OWN = '\u2060'; // an invisible sign before a text that a person has typed, only while the drawing goes into the PDF

    // The program keeps captions of its own as comments too: of a device, such as "Электрощиток", and of a niche in a ceiling.
    const isReadyMade = ({text, label, name_item, id_item}) => [name_item, ITEMS[id_item]?.props.name, label === 'niche' && 'ceiling_niche'].some(name => global_tools[name]?.comment === text);

    // Comments go to paper as they were typed, also when they look like a caption of the program.
    const commentLines = () => Object.values(COMMENTS).filter(comment => comment.legend?.node && !isReadyMade(comment))
        .flatMap(({legend: {node}}) => [node, ...node.querySelectorAll('tspan')]).filter(node => !node.childElementCount && node.textContent);

    const convert = window.svg2pdf;
    window.svg2pdf = function(...args) {
        const nodes = typeof project !== 'undefined' && project.print_mode ? commentLines() : [], texts = nodes.map(node => node.textContent);
        nodes.forEach((node, i) => { node.textContent = OWN + texts[i]; });
        try {
            return convert.apply(this, args);
        } finally {
            nodes.forEach((node, i) => { node.textContent = texts[i]; });
        }
    };

    // Every PDF of the core goes through text(x, y, text, …), the drawing too: there a matrix follows.
    jsPDF.API.events.push(['initialized', function() {
        const write = this.text;
        this.text = function(x, y, text, ...rest) {
            if (typeof text === 'string' && text.includes(OWN)) return write.call(this, x, y, text.replaceAll(OWN, ''), ...rest);
            const own = typeof project !== 'undefined' && project.print_mode && typeof text === 'string' ? say(text) : text;
            if (own !== text && typeof rest[1] === 'object' && rest[1]) {
                const width = value => this.getStringUnitWidth(value) * this.internal.getFontSize();
                x += (width(text) - width(own)) / 2; // a caption stays in the middle of its place
            }
            return write.call(this, x, y, own, ...rest);
        };
    }]);

    // All sheets that have something on them.
    function save() {
        if (!WALLS.length() && !PILLARS.length()) return warning.show('yellow', l10n.pdf_project_empty); // print3() would stay in its printing mode
        const {x, y, width, height, zoom} = svg.viewbox(), sheet = plan, message = document.getElementById('fog_message');
        let failed = false, seen = '', quiet = 0;
        const fail = () => { failed = true; };
        window.addEventListener('error', fail);
        // print3() draws every sheet in a timer of its own and puts the editor back in the last one. An error in a timer skips a
        // sheet, an error in the last one leaves the editor covered. "quiet" = seconds without a new sheet after an error.
        const watch = setInterval(() => {
            quiet = failed && message.textContent === seen ? quiet + 1 : 0;
            seen = message.textContent;
            if (project.print_mode && quiet < 5) return;
            clearInterval(watch);
            window.removeEventListener('error', fail);
            if (project.print_mode) recover({x, y, width, height}, zoom, sheet);
            if (failed) warning.show('red', 'Не удалось подготовить PDF полностью. Чертёж не изменился, попробуйте ещё раз.', 8000);
        }, 1000);
        try {
            print3('l', '', new Date().toLocaleDateString('uk-UA'), [0], undefined, 1);
        } catch (error) {
            failed = true;
            console.error(error);
        }
    }

    // What print3() does at its end.
    function recover(view, zoom, sheet) {
        plan = sheet;
        plans = ['a', 'b'].includes(sheet) ? 'ab' : 'cd';
        plan_group = ['a', 'b', 'c'].includes(sheet) ? 'a' : 'b';
        plan_ = 0;
        Object.assign(project, {patternScale: 1, font: 'normal', print_mode: false});
        for (const name of ['prs', 'prs_signs', 'prs_dimensions', 'prs_sockets', 'prs_additions']) layers[name].clear();
        for (const room of Object.values(ROOMS2)) room.SIGNS?.clear();
        stamp.clear();
        project.show();
        visibility.set(plan);
        project.draw({rooms: 1});
        svg.viewbox(view);
        svg.zoom(zoom);
        grid.init();
        grid.update();
        serviceLayer.show();
        $('#fog, #fog_message').hide();
    }

    // Prints the sheet on the screen without the grid and puts everything back whatever happens.
    function sheet(print) {
        const hidden = ['SvgjsG1012', 'SvgjsG1352'].map(id => document.getElementById(id)).filter(node => node && node.style.display !== 'none');
        const displays = hidden.map(node => node.style.display);
        for (const node of hidden) node.style.display = 'none';
        if (hidden.length) pdfprint = 0; // the core must not scale the drawing when the print window changes the size of the page
        try {
            translated(print);
        } catch (error) {
            pdfprint = 1;
            throw error;
        } finally {
            hidden.forEach((node, i) => { node.style.display = displays[i]; });
        }
    }

    // Shows the ready-made captions of the drawing in Ukrainian while the browser copies it.
    function translated(print) {
        const typed = new Set(commentLines());
        const nodes = [...document.querySelectorAll('#main_svg text, #main_svg tspan')].filter(node => !node.childElementCount && !typed.has(node))
            .map(node => ({node, text: node.textContent})).filter(({text}) => say(text) !== text);
        for (const {node, text} of nodes) node.textContent = say(text);
        try {
            print();
        } finally {
            for (const {node, text} of nodes) node.textContent = text;
        }
    }

    $(() => {
        PDFUploader.prototype.isCompatible = () => true;
        PDFUploader.prototype.upload = function() { this.callback_error(); }; // the core saves the file itself then
        document.getElementById('save_pdf').onclick = save;
    });

    return {save, sheet};
})();
