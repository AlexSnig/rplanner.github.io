// Reads and writes .plan files in one directory, and puts the documents for people there. Names never contain a path.
import { constants } from 'node:fs';
import { mkdir, open, readdir, rename, rm, link } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const MAX_BYTES = 32 * 1024 * 1024;

export function planFiles(directory) {
  function target(name, ending = '.plan') {
    if (!/^[^./\\:\p{Cc}][^/\\:\p{Cc}]*$/u.test(name) || !name.toLowerCase().endsWith(ending) || Buffer.byteLength(name) > 200) {
      throw new Error(`Expected a file name that ends in ${ending}, without directories.`);
    }
    return join(directory, name);
  }

  async function save(name, path, content, overwrite) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    const file = await open(temporary, 'wx', 0o600);
    try {
      try { await file.writeFile(content); await file.sync(); } finally { await file.close(); }
      if (overwrite) await rename(temporary, path);
      else await link(temporary, path).catch(error => {
        throw error.code === 'EEXIST' ? new Error(`"${name}" already exists. Choose another name or pass overwrite: true.`) : error;
      });
    } finally { await rm(temporary, { force: true }); }
    return path;
  }

  return {
    directory,
    async list() {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const entries = await readdir(directory, { withFileTypes: true });
      return entries.filter(entry => entry.isFile() && /^[^.].*\.plan$/i.test(entry.name)).map(entry => entry.name).sort();
    },
    async read(name) {
      const path = target(name);
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
        throw error.code === 'ENOENT' ? new Error(`No file "${name}" in ${directory}. Use list_plan_files.`) : error;
      });
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_BYTES) throw new Error('Expected a regular file of at most 32 MiB.');
        return JSON.parse(await file.readFile('utf8'));
      } finally { await file.close(); }
    },
    write: async (name, document, overwrite) => save(name, target(name), JSON.stringify(document), overwrite),
    // "ending" keeps a document from taking the place of a plan.
    writeDocument: async (name, ending, bytes, overwrite) => save(name, target(name, ending), bytes, overwrite),
    checkName: (name, ending) => { target(name, ending); },
  };
}
