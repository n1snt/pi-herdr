import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import subagents from '../src/herdr-subagents.ts';
import { backgroundActivity } from '../src/child-activity.ts';
import { runInNewContext } from 'node:vm';

test('clicking a child keeps its scroll handle across updates and falls back on completion', () => {
  const clicks = new Map();
  function element() {
    let id;
    const node = new Proxy({}, { get: (_, method) => value => {
      if (method === 'id') id = value;
      if (method === 'on_click') clicks.set(id, value);
      return node;
    } });
    return node;
  }
  const source = readFileSync('mods/pi-herdr-tabs/main.js', 'utf8').replace(/^import .*;$/gm, '').replace('export default class', 'class');
  const view = runInNewContext(`${source}\nnew SubagentTabs()`, {
    View: class {}, checking: () => true, props: () => ({}), theme: () => ({}),
    div: element, h_flex: element, v_flex: element, ScrollHandle: { new: () => ({ scroll_to_item() {} }) },
  });
  view.init(); view.render();
  clicks.get('tab-fleet-2')(null, { notify() {} });
  const scroll = view.tabs.get('fleet-2').scroll;
  const entries = [1, 2, 3].map(i => ({ key: `fleet-${i}`, agent: 'scout', activity: 'read', startedAt: Date.now() }));
  view.update(entries); view.update(entries);
  assert.equal(view.selected, 'fleet-2');
  assert.equal(view.tabs.get(view.selected).scroll, scroll);
  const history = view.tabs.get(view.selected).history;
  assert.equal(history.filter(row => row.text === 'read').length, 1);
  entries[1].activity = undefined;
  entries[1].stats = { toolCount: 2, tools: [{ name: 'grep', at: 1000 }, { name: 'grep', at: 2000 }] };
  view.update(entries); view.update(entries);
  assert.equal(history.filter(row => row.text.includes('grep')).length, 2);
  view.update([entries[2]]);
  assert.equal(view.selected, 'fleet-3');
  view.update([]);
  assert.equal(view.tabs.size, 0);
});

test('a background child with no current activity still exposes completed tools, not arguments', t => {
  const home = mkdtempSync(join(tmpdir(), 'herdr-progress-'));
  const old = process.env.PI_SUBAGENTS_TEMP_ROOT;
  process.env.PI_SUBAGENTS_TEMP_ROOT = home;
  t.after(() => {
    if (old === undefined) delete process.env.PI_SUBAGENTS_TEMP_ROOT;
    else process.env.PI_SUBAGENTS_TEMP_ROOT = old;
    rmSync(home, { recursive: true, force: true });
  });
  const id = '12345678-1234-1234-1234-123456789abc';
  const dir = join(home, 'async-subagent-runs', id);
  mkdirSync(dir, { recursive: true });
  const agent = 'scout';
  const step = { id: 'step:0', agent, state: 'running', activity: { toolCount: 17 } };
  const runs = [{ id, startedAt: 10, children: [step] }];
  const entry = { agent, startedAt: 10 };
  const stats = () => backgroundActivity(entry, runs, [entry]);
  assert.equal(stats().toolCount, 17);
  writeFileSync(join(dir, 'status.json'), JSON.stringify({ runId: id, steps: [{
    agent, toolCount: 18, turnCount: 9, recentOutput: ['private'],
    recentTools: [{ tool: 'read', args: 'private', endMs: 100 }, { tool: 'grep', args: 'private', endMs: 120 }],
  }] }));
  assert.deepEqual(stats().tools, [{ name: 'read', at: 100 }, { name: 'grep', at: 120 }]);
  assert.equal(stats().toolCount, 18);
  assert.doesNotMatch(JSON.stringify(stats()), /private/);
  assert.equal(backgroundActivity(entry, runs, [entry, entry]), undefined);
});

test('opt-in tabs publish only live display data and serialize open/close', async t => {
  const home = mkdtempSync(join(tmpdir(), 'herdr-tabs-'));
  const previous = { ...process.env };
  const env = { HOME: home, HERDR_APP_HOME: join(home, 'app'),
    HC_TERMINAL_ID: 't9', PI_HERDR_TABS: '1', PATH: `${home}:${previous.PATH}` };
  Object.assign(process.env, env);
  t.after(() => {
    for (const k of Object.keys(env)) {
      if (previous[k] === undefined) delete process.env[k]; else process.env[k] = previous[k];
    }
    rmSync(home, { recursive: true, force: true });
  });
  const setup = (...args) => execFileSync(process.execPath, ['bin/setup.mjs', ...args]);
  setup('install', '--tabs', '--services');
  const config = join(home, '.config/pi-herdr/tabs');
  assert.ok(existsSync(config));
  const layout = join(home, 'layout');
  const owner = { type: 'block', content: { terminal: 't9' } };
  writeFileSync(layout, JSON.stringify({ spaces: [{ tabs: [{ root: owner }] }] }));
  writeFileSync(join(home, 'hc'), `#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
path = Path(os.environ['HOME']) / 'layout'
req = json.load(sys.stdin)
if req['method'] == 'doc.set':
    path.write_text(json.dumps(req['params']['value']))
print(json.dumps({'result': {'value': json.loads(path.read_text()), 'version': 1}}))
`, { mode: 0o700 });
  const bus = new EventEmitter();
  const hooks = {};
  subagents({ on: (name, fn) => { hooks[name] = fn; }, events: {
    on(name, fn) { bus.on(name, fn); return () => bus.off(name, fn); }, emit: bus.emit.bind(bus),
  } });
  const child = { key: 'fleet-1', agent: 'scout', activity: 'Reading files · read', startedAt: Date.now(),
    task: 'private prompt', arguments: 'private args', tokens: { total: 42 } };
  let entries = [child];
  bus.on('subagents:rpc:v1:request', ({ requestId }) => bus.emit(`subagents:rpc:v1:reply:${requestId}`,
    { success: true, data: { fleet: { entries } } }));
  const snapshot = join(home, '.cache/pi-herdr/t9.json');
  const root = () => JSON.parse(readFileSync(layout)).spaces[0].tabs[0].root;
  async function until(fn) {
    for (let i = 0; i < 100 && !fn(); i++) await delay(30);
    assert.ok(fn());
  }
  try {
    hooks.session_start({}, { mode: 'tui' });
    hooks.tool_execution_start({ toolName: 'subagent', toolCallId: 'a', args: { agent: 'scout', label: 'Inspect files' } });
    hooks.tool_execution_update({ toolName: 'subagent', toolCallId: 'a', partialResult: { details: {
      progress: [{ agent: 'scout', recentTools: [{ tool: 'find', args: 'private' }], toolCount: 1 }],
    } } });
    await until(() => root().type === 'row');
    assert.equal(JSON.parse(readFileSync(snapshot)).panels[0].stats.tools[0].name, 'find');
    const row = root();
    assert.equal(row.children[1].content.mod, 'pi-herdr-tabs');
    assert.doesNotMatch(readFileSync(snapshot, 'utf8'), /private/);
    entries = [child, { ...child, key: 'fleet-2', role: 'Review code' }];
    bus.emit('subagent:jobs-changed');
    const panels = () => JSON.parse(readFileSync(snapshot)).panels;
    await until(() => panels().length === 2);
    assert.deepEqual(panels().map(p => p.label), ['Inspect files', 'Review code']);
    assert.deepEqual(root(), row);
    entries = [];
    hooks.tool_execution_end({ toolName: 'subagent', toolCallId: 'a', result: { details: { results: [{ agent: 'scout', exitCode: 0 }] } } });
    await until(() => root().type === 'block');
    assert.deepEqual(root(), owner);
    assert.deepEqual(panels(), []);
  } finally { await hooks.session_shutdown(); }
  assert.ok(!existsSync(snapshot));
  setup('uninstall');
  assert.ok(!existsSync(config));
});
