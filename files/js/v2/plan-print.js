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

    // Every PDF of the core goes through text(x, y, text, …), the drawing too: there a matrix follows.
    jsPDF.API.events.push(['initialized', function() {
        const write = this.text;
        this.text = function(x, y, text, ...rest) {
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
        print3('l', '', new Date().toLocaleDateString('uk-UA'), [0], undefined, 1);
    }

    // Shows the ready-made captions of the drawing in Ukrainian while the browser copies it.
    function translated(print) {
        const nodes = [...document.querySelectorAll('#main_svg text, #main_svg tspan')].filter(node => !node.childElementCount)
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

    return {save, translated};
})();
