// Keeps earlier versions of the project as .plan files that the editor can open.
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const INTERVAL = 10 * 60_000;
const RECENT = 24; // the newest copies, all of them
const DAYS = 30; // before that, the last copy of each day
const NAME = /^(\d{4})-(\d\d)-(\d\d) (\d\d)-(\d\d)-(\d\d)\.plan$/;

const two = number => String(number).padStart(2, '0');
const nameOf = date => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ` +
  `${two(date.getHours())}-${two(date.getMinutes())}-${two(date.getSeconds())}.plan`;

function timeOf(name) {
  const [year, month, ...rest] = name.match(NAME).slice(1).map(Number);
  return new Date(year, month - 1, ...rest).getTime();
}

export function createBackups(directory, now = () => new Date()) {
  let last;

  // Newest first. Files with other names belong to the user and are left alone.
  async function list() {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    return (await readdir(directory)).filter(name => NAME.test(name)).sort().reverse();
  }

  async function prune() {
    const days = new Set();
    for (const name of (await list()).slice(RECENT)) {
      const day = name.slice(0, 10);
      if (days.has(day) || days.size === DAYS) await rm(join(directory, name));
      else days.add(day);
    }
  }

  // "read" returns the version that is about to be replaced, or null when there is nothing to keep.
  return async function keep(read) {
    const date = now();
    if (last === undefined) {
      const [newest] = await list();
      last = newest ? timeOf(newest) : -Infinity;
    }
    const age = date - last;
    if (age >= 0 && age < INTERVAL) return;
    const document = read();
    if (!document) return;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, nameOf(date));
    await writeFile(path + '.tmp', JSON.stringify(document), { mode: 0o600, flush: true });
    await rename(path + '.tmp', path);
    last = date.getTime();
    await prune();
  };
}
