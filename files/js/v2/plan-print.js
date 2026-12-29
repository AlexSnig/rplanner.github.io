// Prints the plan in Ukrainian: all sheets as one PDF, or the sheet on the screen through the print window of the browser.
//
// The core builds the PDF in print3(): the drawing of every sheet that is not empty, its name, its legend and the wall elevations.
// It then hands the file to a server of its authors to shrink. There is none here, so it used to send the same piece for ever
// and to leave the page covered. Now the file is saved as it is.
const planPrint = (() => {
    const {say} = printLanguage;

    const titled = name => name.replace(/^Plan #\S* /, 'План ');

    function saveFile(file, name) {
        const link = Object.assign(document.createElement('a'), {href: URL.createObjectURL(file), download: titled(name)});
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    }
    let receive = saveFile; // who gets the PDF of the core
    window.saveAs ||= (file, name) => receive(file, name); // the core calls it, but its library is not on the page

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

    const isPageNumber = text => typeof text === 'string' && text.startsWith(l10n.pdf_title_page + ' ') && /^\d+$/.test(text.slice(l10n.pdf_title_page.length + 1));

    // The core draws the elevations of the walls after all sheets. They belong behind the sheet that shows where these walls are.
    function bringElevations(pdf, labels) {
        const isElevation = label => label?.sheet === 'projections', sheet = labels.findIndex(isElevation);
        let place = sheet;
        for (let page = sheet + 1; sheet > 0 && page < labels.length; page++) {
            if (!isElevation(labels[page]) || page === ++place) continue;
            pdf.movePage(page, place);
            for (const list of [labels, pdf.annotationPlugin.annotations]) list.splice(place, 0, ...list.splice(page, 1)); // the library leaves the links behind
        }
    }

    // The core prints the sheets in the order of its list, people know the order of the tabs.
    function followTabs() {
        const tabs = [...document.querySelectorAll('#groups_navi .groups_navi_item')].map(tab => rename_plan(tab.dataset.plan));
        const place = ({sys}) => tabs.includes(sys) ? tabs.indexOf(sys) : tabs.length;
        plan_names.sort((a, b) => place(a) - place(b));
    }

    // Every PDF of the core goes through text(x, y, text, …), the drawing too: there a matrix follows.
    jsPDF.API.events.push(['initialized', function() {
        const write = this.text, output = this.output, labels = []; // labels[page] = the number of the page, to be written later
        this.text = function(x, y, text, ...rest) {
            if (typeof text === 'string' && text.includes(OWN)) return write.call(this, x, y, text.replaceAll(OWN, ''), ...rest);
            if (typeof project !== 'undefined' && project.print_mode && isPageNumber(text)) {
                labels[this.internal.getCurrentPageInfo().pageNumber] = {sheet: plan, place: [x, y], rest};
                return this;
            }
            const own = typeof project !== 'undefined' && project.print_mode && typeof text === 'string' ? say(text) : text;
            if (own !== text && typeof rest[1] === 'object' && rest[1]) {
                const width = value => this.getStringUnitWidth(value) * this.internal.getFontSize();
                x += (width(text) - width(own)) / 2; // a caption stays in the middle of its place
            }
            return write.call(this, x, y, own, ...rest);
        };
        this.output = function(...args) {
            if (labels.length) {
                bringElevations(this, labels);
                this.setFont('Isocpeur').setFontSize(16).setTextColor('#ffffff'); // as in the core
                labels.forEach(({place, rest}, page) => {
                    this.setPage(page);
                    write.call(this, ...place, say(`${l10n.pdf_title_page} ${page}`), ...rest);
                });
                labels.length = 0;
            }
            return output.apply(this, args);
        };
    }]);

    const isEmpty = () => !WALLS.length() && !PILLARS.length(); // print3() would stay in its printing mode

    // All sheets that have something on them. "file" may be missing or not complete when "failed" is set.
    const make = () => new Promise(resolve => {
        const {x, y, width, height, zoom} = svg.viewbox(), sheet = plan, message = document.getElementById('fog_message');
        let failed = false, seen = '', quiet = 0, late = 0, made = {}, watch = null;
        const fail = () => { failed = true; };
        window.addEventListener('error', fail);
        // print3() draws every sheet in a timer of its own and puts the editor back in the last one. An error in a timer skips a
        // sheet, an error in the last one leaves the editor covered. "quiet" = seconds without a new sheet after an error.
        const check = () => {
            quiet = failed && message.textContent === seen ? quiet + 1 : 0;
            seen = message.textContent;
            if (project.print_mode && quiet < 5) return;
            if (!made.file && !failed && late++ < 5) return;
            if (!watch) return;
            watch = clearInterval(watch);
            window.removeEventListener('error', fail);
            receive = saveFile;
            if (project.print_mode) recover({x, y, width, height}, zoom, sheet);
            resolve({...made, failed: failed || !made.file});
        };
        watch = setInterval(check, 1000);
        // The browser wakes an interval of a tab in the background once a minute, so the file itself says that it is ready.
        receive = (file, name) => {
            made = {file, name};
            setTimeout(check);
        };
        try {
            print3('l', '', new Date().toLocaleDateString('uk-UA'), [0], undefined, 1);
        } catch (error) {
            failed = true;
            console.error(error);
        }
    });

    async function save() {
        if (isEmpty()) return warning.show('yellow', l10n.pdf_project_empty);
        const {file, name, failed} = await make();
        if (file) saveFile(file, name);
        if (failed) warning.show('red', 'Не удалось подготовить PDF полностью. Чертёж не изменился, попробуйте ещё раз.', 8000);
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
        followTabs();
        PDFUploader.prototype.isCompatible = () => true;
        PDFUploader.prototype.upload = function() { this.callback_error(); }; // the core saves the file itself then
        document.getElementById('save_pdf').onclick = save;
    });

    // For agents: the same file, handed over instead of being downloaded.
    async function file() {
        if (isEmpty()) throw new Error('The plan has no walls yet, so there is nothing to print.');
        const {file, name, failed} = await make();
        if (failed) throw new Error('The PDF is not complete. The drawing has not changed, try again.');
        return {file, name: titled(name)};
    }

    return {save, sheet, file};
})();
