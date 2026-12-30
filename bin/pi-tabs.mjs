#!/usr/bin/env node
// Read-only terminal. Use Pi's renderers, never create an agent session or execute a tool.
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, watchFile, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const agentDir = join(homedir(), '.pi/agent');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const factories = { read: 'Read', grep: 'Grep', ls: 'Ls', find: 'Find', bash: 'Bash', edit: 'Edit', write: 'Write' };

export async function renderer(dir = agentDir) {
  const install = join(dir, 'install');
  const version = readFileSync(join(install, 'current-version'), 'utf8').trim();
  const base = join(install, 'releases', version, 'node_modules/@earendil-works');
  const sdk = await import(join(base, 'pi-coding-agent/dist/index.js'));
  const tui = await import(join(base, 'pi-tui/dist/index.js'));
  const { KeybindingsManager } = await import(join(base, 'pi-coding-agent/dist/core/keybindings.js'));
  tui.setKeybindings(KeybindingsManager.create(dir));
  let settings = {};
  try { settings = json(join(dir, 'settings.json')); } catch {}
  sdk.initTheme(settings.theme, false);
  const ui = { requestRender() {} };
  const options = { showImages: false, outputPad: settings.outputPad ?? 1 };
  const task = (label, width) => new sdk.UserMessageComponent(label, undefined, options.outputPad).render(width).map(safeLine);
  return { ...tui, task, render(messages, width, expanded, cwd) {
    const components = [], calls = new Map();
    for (const m of messages) {
      if (!Array.isArray(m?.content)) continue;
      if (m.role === 'assistant') {
        // Skip private thinking, system instructions and delegation wrappers.
        const content = m.content.filter(c => c.type === 'text' && typeof c.text === 'string');
        if (content.length) components.push(new sdk.AssistantMessageComponent({ ...m, content }, true));
        for (const c of m.content) {
          if (c.type !== 'toolCall' || typeof c.name !== 'string') continue;
          const factory = Object.hasOwn(factories, c.name) && sdk[`create${factories[c.name]}ToolDefinition`];
          const definition = factory ? factory(cwd) : undefined;
          const tool = new sdk.ToolExecutionComponent(c.name, c.id, c.arguments || {}, options, definition, ui, cwd);
          // Do not request live edit previews from disk; render only recorded diffs.
          tool.setExpanded(expanded);
          calls.set(c.id, tool);
          components.push(tool);
        }
      } else if (m.role === 'toolResult') {
        calls.get(m.toolCallId)?.updateResult({ ...m, content: m.content.filter(c => c.type === 'text') });
      }
    }
    return components.flatMap(component => component.render(width)).map(safeLine);
  } };
}

// Preserve Pi colours, not terminal commands, links or clipboard sequences from tool output.
export function safeLine(text) {
  return String(text).replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b(?!\[[0-9;:]*m)|[\x00-\x1a\x1c-\x1f\x7f-\x9f]/g, '');
}

export function readMessages(file, root = join(agentDir, 'sessions')) {
  const real = realpathSync(file);
  if (!real.startsWith(realpathSync(root) + sep) || !real.endsWith('/session.jsonl')) return [];
  const fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid()) return [];
    const buf = Buffer.alloc(Math.min(stat.size, 2 * 1024 * 1024));
    const bytes = readSync(fd, buf, 0, buf.length, stat.size - buf.length);
    const messages = [];
    for (const line of buf.toString('utf8', 0, bytes).split('\n').slice(-250)) {
      try {
        const record = JSON.parse(line);
        if (record.type === 'message' && ['assistant', 'toolResult'].includes(record.message?.role)) messages.push(record.message);
      } catch { /* partial first or last record */ }
    }
    return messages;
  } finally { closeSync(fd); }
}

export class Tabs {
  items = new Map();
  selected;
  update(data) {
    const live = new Set();
    for (const entry of data.panels || []) {
      live.add(entry.key);
      const tab = this.items.get(entry.key) || { expanded: false, offset: null };
      tab.file = entry.stats?.session || tab.file;
      tab.entry = entry;
      tab.ended = undefined;
      this.items.set(entry.key, tab);
      this.selected ??= entry.key;
    }
    for (const [key, tab] of this.items) {
      if (live.has(key) || tab.ended) continue;
      const row = data.rows?.find(r => r.agent === tab.entry.agent && r.startedAt === tab.entry.startedAt && r.endedAt);
      tab.ended = row?.endedAt || data.at;
      tab.failed = row?.status === 'blocked';
    }
  }
  close(key) {
    if (!this.items.get(key)?.ended) return;
    this.items.delete(key);
    if (key === this.selected) this.selected = this.items.keys().next().value;
  }
}

// Use Herdr's terminal foreground, background and ANSI palette so the tab strip
// follows the window theme. Reset reverse video before painting each status chip.
export function tabBar(tabs, width, pi) {
  const reset = '\x1b[0m';
  const cells = [...tabs.items].map(([key, tab], i) => {
    const selected = key === tabs.selected;
    const ink = selected ? '\x1b[7;1m' : '\x1b[39;49m';
    const edge = selected ? '' : '\x1b[90m│' + reset;
    const [status, color] = tab.failed ? ['FAILED', 101] : tab.ended ? ['DONE', 104] : ['WORKING', 102];
    const badge = '\x1b[1;30;' + color + 'm ' + status + ' ' + reset;
    const name = safeLine(tab.entry.agent).replace(/\x1b\[[0-9;:]*m/g, '');
    const title = name.charAt(0).toUpperCase() + name.slice(1);
    const number = String(i + 1).padStart(2, '0');
    const close = selected && tab.ended ? ' × ' : ' ';
    const prefix = width < 54 ? ' ' : ' >_ ';
    const label = pi.truncateToWidth(number + ' / ' + title, Math.max(2, Math.min(20, width - prefix.length - status.length - close.length - 5)));
    const text = edge + ink + prefix + label + ' ' + reset + badge + ink + close + reset + edge;
    return { key, text, size: pi.visibleWidth(text), canClose: selected && !!tab.ended };
  });
  if (!cells.length) return { bar: '', hits: [] };
  const selected = cells.findIndex(c => c.key === tabs.selected);
  let first = selected, used = cells[selected].size;
  while (first > 0 && used + 1 + cells[first - 1].size <= width) used += 1 + cells[--first].size;
  const hits = [];
  let bar = '', x = 0;
  for (const cell of cells.slice(first)) {
    if (x && x + 1 + cell.size > width) break;
    if (x) { bar += ' '; x++; }
    bar += cell.text;
    hits.push({ key: cell.key, start: x + 1, end: x + cell.size, canClose: cell.canClose });
    x += cell.size;
  }
  return { bar, hits };
}

// A Herdr pane header can take over the tab strip. Only send display metadata,
// never terminal content, session paths or tool arguments. Keep the terminal
// strip until a header actually attaches (other layouts need the fallback).
export function paneHeader(file, tabs, session, redraw) {
  const command = file + '.action';
  let previous, attached = false;
  function publish() {
    const state = JSON.stringify({ session, selected: tabs.selected,
      items: [...tabs.items].map(([key, { entry, ended, failed }]) => ({
        key, agent: entry.agent, label: entry.label,
        status: failed ? 'blocked' : ended ? 'done' : 'working',
      })) });
    if (previous !== state) {
      writeFileSync(file + '.tmp', state, { mode: 0o600 });
      renameSync(file + '.tmp', file);
      previous = state;
    }
    return attached;
  }
  rmSync(command, { force: true });
  watchFile(command, { interval: 65, persistent: false }, stat => {
    if (!stat.size || stat.size > 1024) return;
    let request;
    try { request = json(command); } catch { return; }
    rmSync(command, { force: true });
    if (request?.session !== session) return;
    const { action, key } = request;
    if (action === 'attach') attached = true;
    else if (action === 'select' && tabs.items.has(key)) tabs.selected = key;
    else if (action === 'close') tabs.close(key);
    else return;
    redraw();
  });
  process.on('exit', () => {
    rmSync(file, { force: true });
    rmSync(command, { force: true });
  });
  return publish;
}

async function main(owner) {
  if (!/^t[a-zA-Z0-9]+$/.test(owner) || !process.stdin.isTTY) return;
  const path = join(homedir(), '.cache/pi-herdr', `${owner}.json`);
  const tabs = new Tabs();
  const initial = json(path);
  if (!initial.viewer) return;
  tabs.update(initial);
  // A failed or cancelled layout transaction must not leave a hidden viewer.
  setTimeout(() => {
    try {
      const spaces = JSON.parse(execFileSync('herdr-app', ['ls'], { timeout: 2500 })).spaces;
      if (spaces.some(s => s.tabs.some(t => t.terminals.some(p => p.terminal === process.env.HC_TERMINAL_ID)))) return;
    } catch {}
    process.exit(0);
  }, 5000).unref();
  const pi = await renderer();
  const out = process.stdout, input = process.stdin;
  let hits = [], height = 1, total = 0, lastFrame;
  const reset = '\x1b[0m';
  const tid = process.env.HC_TERMINAL_ID;
  const publish = /^t[a-zA-Z0-9]+$/.test(tid)
    ? paneHeader(join(homedir(), '.cache/pi-herdr', `header-${tid}.json`), tabs, initial.viewer.session, draw)
    : () => false;
  function draw() {
    const tab = tabs.items.get(tabs.selected);
    if (!tab) return process.exit(0);
    const width = Math.max(10, out.columns || 80);
    const clip = s => pi.truncateToWidth(safeLine(s), width);
    const strip = publish() ? null : tabBar(tabs, width, pi);
    hits = strip?.hits ?? [];
    const e = tab.entry;
    const seconds = Math.max(0, Math.floor(((tab.ended || Date.now()) - e.startedAt) / 1000));
    const status = tab.failed ? 'FAILED' : tab.ended ? 'DONE' : 'LIVE';
    const summary = `${status} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} · ${e.tokens || 0} tokens · ${e.stats?.toolCount || 0} tools`;
    const lines = strip
      ? [clip(strip.bar), clip(`\x1b[1;96m ${e.label || e.agent}`), clip(`\x1b[90m ${summary}`)]
      : pi.task(e.label || e.agent, width).slice(0, Math.max(1, (out.rows || 24) - 3)).map(clip);
    const headerRows = lines.length;
    height = Math.max(1, (out.rows || 24) - headerRows - 1);
    let body;
    try {
      const size = statSync(tab.file).size;
      const stamp = `${tab.file}:${size}:${width}:${tab.expanded}`;
      if (tab.stamp !== stamp) {
        tab.lines = pi.render(readMessages(tab.file), width, tab.expanded, initial.viewer.cwd || homedir());
        tab.stamp = stamp;
      }
      body = tab.lines;
    } catch { /* A child can start before its session file exists. */ }
    if (!body?.length) body = [e.activity || e.stats?.current || (tab.ended ? 'No saved messages' : 'Agent started'), ...(e.stats?.tools || []).map(t => `  · ${t.name}`)];
    total = body.length;
    const start = Math.min(tab.offset ?? Infinity, Math.max(0, total - height));
    lines.push(...body.slice(start, start + height).map(clip));
    while (lines.length < height + headerRows) lines.push('');
    const hint = `Ctrl+O ${tab.expanded ? 'collapse' : 'expand'}`;
    lines.push(clip(strip ? `\x1b[90m Tab switch · ${hint} · x close done · q close` : `\x1b[90m ${summary} · ${hint}`));
    const frame = lines.map((line, i) => `\x1b[${i + 1};1H${reset}\x1b[K${line}${reset}`).join('');
    if (lastFrame !== frame) out.write(frame);
    lastFrame = frame;
  }
  function key(data) {
    const tab = tabs.items.get(tabs.selected);
    const keys = [...tabs.items.keys()];
    const scroll = delta => {
      if (!tab) return;
      const bottom = Math.max(0, total - height);
      const next = Math.max(0, (tab.offset ?? bottom) + delta);
      tab.offset = next >= bottom ? null : next;
    };
    if (data === 'q' || data === '\x03') process.exit(0);
    if (['\t', '\x1b[Z', '\x1b[C', '\x1b[D'].includes(data)) {
      const direction = data === '\t' || data === '\x1b[C' ? 1 : -1;
      tabs.selected = keys[(keys.indexOf(tabs.selected) + direction + keys.length) % keys.length];
    }
    if (data === 'x') tabs.close(tabs.selected);
    if (data === '\x0f' && tab) tab.expanded = !tab.expanded;
    if (data === '\x1b[A' || data === 'k') scroll(-1);
    if (data === '\x1b[B' || data === 'j') scroll(1);
    if (data === '\x1b[5~') scroll(-height);
    if (data === '\x1b[6~') scroll(height);
    for (const [, button, col, row] of data.matchAll(/\x1b\[<(\d+);(\d+);(\d+)M/g)) {
      if (button === '64' || button === '65') scroll(button === '64' ? -3 : 3);
      if (button !== '0' || row !== '1') continue;
      const hit = hits.find(h => +col >= h.start && +col <= h.end);
      if (!hit) continue;
      if (hit.canClose && +col >= hit.end - 1) tabs.close(hit.key);
      else tabs.selected = hit.key;
    }
    if (!tabs.items.size) process.exit(0);
    draw();
  }
  input.setRawMode(true);
  input.setEncoding('utf8');
  input.on('data', key);
  out.on('resize', draw);
  out.write('\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h');
  process.on('exit', () => out.write('\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l'));
  draw();
  setInterval(() => {
    try {
      const data = json(path);
      if (data.viewer?.session !== initial.viewer.session) process.exit(0);
      process.kill(initial.viewer.pid, 0);
      tabs.update(data);
    } catch { process.exit(0); }
    draw();
  }, 500);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch(() => { process.stderr.write('Pi viewer unavailable. Check the local Pi installation.\n'); process.exitCode = 1; });
}
