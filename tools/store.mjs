import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { applyCommands, demoProject, validateProject } from '../electrical/model.mjs';
export class ProjectStore {
  #state; #past = []; #future = []; #queue = Promise.resolve();
  constructor(directory) { this.directory = directory; }
  async open() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      this.#state = JSON.parse(await readFile(join(this.directory, 'project.json'), 'utf8'));
      validateProject(this.#state.project);
      if (!Number.isSafeInteger(this.#state.revision) || this.#state.revision < 0) throw new Error('Invalid saved revision');
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Не вдалося відкрити збережений проєкт. Файл залишено без змін.', { cause: error });
      this.#state = { revision: 0, project: demoProject() };
      await this.#save(this.#state);
    }
    return this;
  }
  get() { return structuredClone({ ...this.#state, canUndo: this.#past.length > 0, canRedo: this.#future.length > 0 }); }
  async #save(state) {
    const temp = join(this.directory, 'project.json.tmp');
    await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
    await rename(temp, join(this.directory, 'project.json'));
  }
  #enqueue(expectedRevision, operation) {
    const result = this.#queue.then(async () => {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw Object.assign(new Error('expectedRevision: потрібне ціле число ≥ 0 — поточна ревізія з GET /api/state або rplanner_get_project.'), { status: 400 });
      if (expectedRevision !== this.#state.revision) throw Object.assign(new Error('Проєкт уже змінився. Оновіть стан і повторіть дію.'), { status: 409 });
      const { project, past, future } = operation();
      validateProject(project);
      const next = { project, revision: this.#state.revision + 1 };
      await this.#save(next);
      this.#state = next; this.#past = past; this.#future = future;
      for (const history of [this.#past, this.#future]) {
        while (history.length > 30 || (history.length && JSON.stringify(history).length > 24_000_000)) history.shift();
      }
      return this.get();
    });
    this.#queue = result.catch(() => {});
    return result;
  }
  apply(expectedRevision, commands) {
    return this.#enqueue(expectedRevision, () => ({ project: applyCommands(this.#state.project, commands), past: [...this.#past, this.#state.project], future: [] }));
  }
  replace(expectedRevision, project) {
    return this.#enqueue(expectedRevision, () => ({ project: structuredClone(validateProject(project)), past: [...this.#past, this.#state.project], future: [] }));
  }
  history(expectedRevision, action) {
    return this.#enqueue(expectedRevision, () => {
      if (!['undo', 'redo'].includes(action)) throw new Error('Невідома дія історії');
      const source = action === 'undo' ? this.#past : this.#future;
      if (!source.length) throw new Error('Історія порожня');
      return action === 'undo'
        ? { project: source.at(-1), past: source.slice(0, -1), future: [...this.#future, this.#state.project] }
        : { project: source.at(-1), past: [...this.#past, this.#state.project], future: source.slice(0, -1) };
    });
  }
}
