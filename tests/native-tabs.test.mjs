import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Tabs, tabBar, renderer, readMessages, safeLine } from '../bin/pi-tabs.mjs';
import { summarize } from '../src/child-activity.ts';

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-viewer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('native opt-in records a session reference, not message content', t => {
  const home = temporary(t);
  const setup = (...args) => execFileSync(process.execPath, ['bin/setup.mjs', ...args], {
    env: { ...process.env, HOME: home, HERDR_APP_HOME: join(home, 'app') },
  });
  setup('install', '--native-tabs', '--services');
  const marker = join(home, '.config/pi-herdr/native-tabs');
  assert.ok(existsSync(marker));
  setup('uninstall');
  assert.ok(!existsSync(marker));
  const step = { sessionFile: '/child/session.jsonl', recentOutput: ['private'] };
  assert.equal(summarize(step).session, undefined);
  assert.equal(summarize(step, true).session, step.sessionFile);
  assert.doesNotMatch(JSON.stringify(summarize(step, true)), /private/);
});

test('finished children retain their tab, transcript and scroll position until dismissed', () => {
  const tabs = new Tabs();
  const a = { key: 'fleet-1', agent: 'scout', startedAt: 1, stats: { session: '/a/session.jsonl' } };
  const b = { key: 'fleet-2', agent: 'scout', startedAt: 2 };
  tabs.update({ at: 3, panels: [a, b] });
  tabs.items.get(a.key).offset = 6;
  tabs.close(a.key);
  assert.equal(tabs.items.size, 2);
  tabs.update({ at: 4, panels: [b] });
  tabs.update({ at: 5, panels: [] });
  assert.equal(tabs.selected, a.key);
  assert.equal(tabs.items.get(a.key).file, a.stats.session);
  assert.equal(tabs.items.get(a.key).offset, 6);
  assert.equal(tabs.items.get(a.key).ended, 4);
  tabs.close(a.key);
  assert.equal(tabs.selected, b.key);
  tabs.update({ at: 100, panels: [] });
  assert.equal(tabs.items.size, 1);
});

test('session tail stays inside the Pi session tree and tolerates partial writes', t => {
  const root = temporary(t), outside = temporary(t);
  const other = join(outside, 'session.jsonl');
  const file = join(root, 'session.jsonl');
  const messages = ['user', 'system', 'assistant', 'toolResult'].map(role => JSON.stringify({ type: 'message', message: { role } })).join('\n');
  writeFileSync(other, messages);
  symlinkSync(other, file);
  assert.deepEqual(readMessages(file, root), []);
  rmSync(file);
  writeFileSync(file, messages + '\n{"type":');
  assert.deepEqual(readMessages(file, root).map(m => m.role), ['assistant', 'toolResult']);
  assert.equal(safeLine('\x1b]52;c;example\x07\x1b[1mhi\x1b[0m'), '\x1b[1mhi\x1b[0m');
});

test('Pi renders tool arguments, recorded output and assistant text without hidden blocks', {
  skip: !existsSync(join(homedir(), '.pi/agent/install/current-version')),
}, async () => {
  const pi = await renderer();
  assert.match(pi.task('Inspect files', 80).join(''), /Inspect files/);
  const tabs = new Tabs();
  const entries = ['scout', 'worker'].map((agent, i) => ({ key: 'fleet-' + (i + 8), agent }));
  tabs.update({ at: 1, panels: entries });
  tabs.update({ at: 2, panels: [entries[1]] });
  const { bar, hits } = tabBar(tabs, 80, pi);
  const plain = pi.stripTerminalSequences(bar);
  assert.match(plain, /01 \/ Scout +DONE +×/);
  assert.match(plain, /02 \/ Worker +WORKING/);
  assert.equal(plain[hits[0].end - 2], '×');
  assert.equal(plain[hits[1].start - 1], '│');
  assert.deepEqual(hits.map(h => h.canClose), [true, false]);
  tabs.selected = entries[1].key;
  assert.deepEqual(tabBar(tabs, 30, pi).hits.map(h => h.key), [tabs.selected]);
  const messages = [
    { role: 'assistant', content: [{ type: 'toolCall', name: 'bash', arguments: { command: 'echo hello' }, id: 'a' }] },
    { role: 'toolResult', toolName: 'bash', toolCallId: 'a', content: [{ type: 'text', text: 'recorded not executed' }], durationMs: 100 },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: 'Finished **checking**.' }] },
  ];
  const text = pi.render(messages, 80, false, homedir()).join('\n');
  assert.match(text, /echo hello/);
  assert.match(text, /recorded not executed/);
  assert.match(text, /Finished/);
  assert.doesNotMatch(text, /private/);
});
