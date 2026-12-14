// Reads and writes .plan files in one directory. Names never contain a path.
import { constants } from 'node:fs';
import { mkdir, open, readdir, rename, rm, link } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const MAX_BYTES = 32 * 1024 * 1024;

export function planFiles(directory) {
  function target(name) {
    if (!/^[^./\\:\p{Cc}][^/\\:\p{Cc}]*\.plan$/iu.test(name) || Buffer.byteLength(name) > 200) {
      throw new Error('Expected a file name that ends in .plan, without directories.');
    }
    return join(directory, name);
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
    async write(name, document, overwrite) {
      const path = target(name);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = join(directory, `.${randomUUID()}.tmp`);
      const file = await open(temporary, 'wx', 0o600);
      try {
        try { await file.writeFile(JSON.stringify(document)); await file.sync(); } finally { await file.close(); }
        if (overwrite) await rename(temporary, path);
        else await link(temporary, path).catch(error => {
          throw error.code === 'EEXIST' ? new Error(`"${name}" already exists. Choose another name or pass overwrite: true.`) : error;
        });
      } finally { await rm(temporary, { force: true }); }
      return path;
    },
  };
}
