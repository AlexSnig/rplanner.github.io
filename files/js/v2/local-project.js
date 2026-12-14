// The static build can still export .plan files without a running local API.
const localProject = (() => {
    let active = false, pending = false, dirty = false, timer = 0;
    const endpoint = '/setup/api/planner/save/';
    function status(message, error = false) {
        const button = document.getElementById('local_project');
        button.hidden = false;
        button.textContent = message;
        button.classList.toggle('failed', error);
    }
    function schedule() {
        if (!active || !project_loaded) return;
        dirty = true;
        status('Есть изменения');
        clearTimeout(timer);
        timer = setTimeout(save, 1100);
    }
    function save() {
        if (!dirty || !active) return;
        if (pending || window.drawing || window.undo_redo_process) {
            clearTimeout(timer);
            timer = setTimeout(save, 500);
            return;
        }
        clearTimeout(timer);
        project.save(false, true);
    }
    function init() {
        if (active) return;
        active = true;
        window.mode_save = 'json';
        status('Локальный проект');
        $('#local_project, #save_as_file').on('click', save);
        document.addEventListener('keydown', event => {
            if ((event.ctrlKey || event.metaKey) && event.code === 'KeyS') {
                event.preventDefault();
                event.stopImmediatePropagation();
                save();
            }
        }, true);
        window.addEventListener('beforeunload', event => {
            if (!dirty && !pending) return;
            event.preventDefault();
            event.returnValue = '';
        });
        $(document).ajaxSend((_, xhr, options) => {
            if (!options.url.startsWith(endpoint)) return;
            clearTimeout(timer);
            pending = true;
            dirty = false;
            status('Сохранение…');
            xhr.done(response => {
                if (response.result === 'success') {
                    if (!dirty) status('Сохранено локально');
                } else failed();
            }).fail(failed).always(() => { pending = false; });
            function failed() {
                dirty = true;
                status(xhr.status === 409 ? 'Конфликт версий · скачайте .plan' : 'Ошибка сохранения · повторить', true);
            }
        });
    }
    return {init, schedule};
})();
