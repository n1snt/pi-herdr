#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const app = process.env.HERDR_APP_HOME || join(homedir(), '.config/herdr-app');
const mods = ['pi-herdr-agents', 'pi-herdr-status', 'pi-herdr-tabs'];
const [action, ...options] = process.argv.slice(2);
const usage = 'Usage: pi-herdr install [--services] [--tabs] [--native-tabs] | check | uninstall';

function check() {
  // Herdr writes IDE support files during check. Never mutate the installed package.
  const temp = mkdtempSync(join(tmpdir(), 'pi-herdr-'));
  try {
    for (const name of mods) {
      const copy = join(temp, name);
      cpSync(join(root, 'mods', name), copy, { recursive: true });
      execFileSync('herdr-app', ['check', copy], { stdio: 'inherit' });
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

function install(remove) {
  const paths = [...mods.flatMap(name => ['mod.json', 'main.js'].map(file => `mods/${name}/${file}`)), 'layouts/pi-herdr.json'];
  const links = paths.map(path => [join(root, path), join(app, path)]);
  if (remove || options.includes('--services')) {
    links.push([join(root, 'bin/herdr-service'), join(homedir(), '.config/pi-herdr/services')]);
  }
  if (remove || options.includes('--native-tabs')) {
    links.push([join(root, 'bin/pi-tabs.mjs'), join(homedir(), '.config/pi-herdr/native-tabs')]);
  }
  if (remove || options.includes('--tabs') || options.includes('--native-tabs')) {
    links.push([join(root, 'mods/pi-herdr-tabs/mod.json'), join(homedir(), '.config/pi-herdr/tabs')]);
  }
  const changes = [];
  for (const [src, dest] of links) {
    const stat = lstatSync(dest, { throwIfNoEntry: false });
    const ours = stat?.isSymbolicLink() && resolve(dirname(dest), readlinkSync(dest)) === src;
    if (remove ? ours : !stat) changes.push([src, dest]);
    else if (!remove && !ours) throw new Error(`Refusing to replace ${dest}`);
  }
  for (const [src, dest] of changes) {
    if (remove) unlinkSync(dest);
    else {
      mkdirSync(dirname(dest), { recursive: true });
      symlinkSync(src, dest);
    }
  }
  console.log(`${remove ? 'Removed' : 'Installed'} ${changes.length} links. Current layout unchanged. Reload Pi.`);
}

try {
  if (options.length && !(action === 'install' && options.every(o => ['--services', '--tabs', '--native-tabs'].includes(o)))) throw new Error(usage);
  if (action === 'check') check();
  else if (action === 'install' || action === 'uninstall') install(action === 'uninstall');
  else if (action === '--help') console.log(usage);
  else throw new Error(usage);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
