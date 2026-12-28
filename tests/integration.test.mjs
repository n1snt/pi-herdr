import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import status from '../src/herdr-status.ts';
import subagents from '../src/herdr-subagents.ts';

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-herdr-test-'));
  const old = { ...process.env };
  process.env.HOME = dir;
  process.env.PI_CODING_AGENT_DIR = join(dir, '.pi/agent');
  process.env.HERDR_APP_HOME = join(dir, 'app');
  t.after(() => {
    for (const k of ['HOME','HC_TERMINAL_ID','PI_CODING_AGENT_DIR','HERDR_APP_HOME']) {
      if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
    }
    rmSync(dir, {recursive:true, force:true});
  });
  return dir;
}
function start(t, id, mode = 'tui') {
  process.env.HC_TERMINAL_ID = id;
  const bus = new EventEmitter();
  const pi = { getAllTools: () => [], events: { emit: bus.emit.bind(bus), on(name, fn) {
    bus.on(name, fn); return () => bus.off(name, fn);
  } }, on: bus.on.bind(bus) };
  const ctx = { mode, model:{provider:'openai-codex'}, isProjectTrusted:()=>false,
    sessionManager:{ getEntries:()=>[{type:'message', message:{role:'assistant',usage:{input:8,output:2}}}] } };
  status(pi); subagents(pi);
  const shutdown = () => bus.emit('session_shutdown');
  t.after(shutdown);
  bus.emit('session_start', {}, ctx);
  return {bus, ctx, shutdown};
}

test('independent local terminals, permission lifecycle, quota privacy and shutdown', t => {
  const dir = join(home(t), '.cache/pi-herdr');
  const a = start(t, 't4p'); start(t,'t2');
  const file = join(dir,'status-t4p.json');
  const snapshot = () => JSON.parse(readFileSync(file));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(snapshot().tokens.input,8);
  const event = {requestId:'private-id', request:{command:'private-command'}};
  a.bus.emit('permissions:ui_prompt',event);
  a.bus.emit('permissions:ui_prompt',event);
  a.bus.emit('after_provider_response',{headers:{'x-codex-primary-used-percent':30,
    'x-codex-primary-window-minutes':300,'x-codex-primary-reset-at':Date.now()/1000+600,other:'private-header'}},a.ctx);
  assert.equal(snapshot().pending,1);
  assert.equal(snapshot().quota.limits[0].left,70);
  assert.doesNotMatch(readFileSync(file,'utf8'),/private-/);
  assert.equal(JSON.parse(readFileSync(join(dir,'status-t2.json'))).pending,0);
  a.bus.emit('permissions:decision',event);
  a.bus.emit('model_select',{},a.ctx);
  assert.equal(snapshot().pending,0);
  assert.equal(snapshot().quota,undefined);
  a.shutdown(); assert.ok(!existsSync(file));
});

test('non-local IDs and noninteractive sessions never publish', t => {
  const dir = home(t);
  start(t,'remote:t3'); start(t,'t4a','rpc'); start(t,'../other');
  assert.ok(!existsSync(join(dir,'.cache')));
});

test('fleet and background RPC project display-only rows', async t => {
  const dir = home(t);
  const {bus,shutdown} = start(t,'t9x');
  const startedAt = Date.now();
  bus.on('subagents:rpc:v1:request', ({requestId}) => bus.emit(`subagents:rpc:v1:reply:${requestId}`,{
    success:true,data:{fleet:{entries:[{agent:'scout',startedAt,task:'private'}]},
    asyncSnapshot:{runs:[{startedAt,children:[{agent:'scout',state:'queued'}]}]}}}));
  await delay(350);
  const path = join(dir,'.cache/pi-herdr/t9x.json');
  assert.deepEqual(JSON.parse(readFileSync(path)).rows,[{agent:'scout',startedAt,status:'idle'}]);
  shutdown(); assert.ok(!existsSync(path));
});

test('installer preflights collisions, repeats safely and removes only its own links', t => {
  const dir = home(t);
  const setup = (...args) => execFileSync(process.execPath,['bin/setup.mjs',...args],{stdio:'pipe'});
  const layout = join(dir,'app/layouts/pi-herdr.json');
  const mod = join(dir,'app/mods/pi-herdr-status/main.js');
  mkdirSync(join(dir,'app/layouts'),{recursive:true}); writeFileSync(layout,'mine');
  assert.throws(()=>setup('install'),/Refusing/); assert.ok(!existsSync(mod));
  rmSync(layout); setup('install'); setup('install','--services'); setup('install');
  assert.equal(realpathSync(mod),resolve('mods/pi-herdr-status/main.js'));
  assert.equal(realpathSync(join(dir,'.config/pi-herdr/services')),resolve('bin/herdr-service'));
  rmSync(layout); writeFileSync(layout,'mine'); setup('uninstall');
  assert.ok(!existsSync(mod)); assert.equal(readFileSync(layout,'utf8'),'mine');
});
