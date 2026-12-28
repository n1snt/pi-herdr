import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { herdrPresenter } from '../src/presenter.ts';

const frame = { tool:'bash', surface:'external_directory', lines:['private display text'], hint:'',
  selected:'approve', actions:[{action:'approve',label:'Yes',key:'y'}, {action:'deny',label:'No',key:'n'}] };
function fixture(t) {
  const env = {...process.env};
  const home = mkdtempSync('/tmp/ph-test-');
  process.env.HOME = home;
  delete process.env.PI_HERDR_PROMPTS;
  t.after(() => {
    for (const k of ['HOME','HC_TERMINAL_ID','PI_HERDR_PROMPTS']) {
      if (env[k] !== undefined) process.env[k] = env[k]; else delete process.env[k];
    }
    rmSync(home, {recursive:true, force:true});
  });
  return join(home,'.cache/pi-herdr/prompts');
}
async function mount(t, dir, terminal) {
  process.env.HC_TERMINAL_ID = terminal;
  const calls = [];
  const display = herdrPresenter({ visible: b => calls.push(b), select: a => calls.push(a) });
  t.after(() => display.close());
  display.update(frame);
  const file = join(dir,terminal);
  const last = existsSync(file) ? readFileSync(file,'utf8').split(':')[0] : null;
  for (let i=0;i<80;i++) {
    if (existsSync(file) && readFileSync(file,'utf8').split(':')[0] !== last) break;
    await wait(10);
  }
  const [id] = readFileSync(file,'utf8').split(':');
  const send = (msg={}) => new Promise((resolve,reject) => {
    const socket = createConnection(join(dir,id));
    let output = '';
    socket.on('connect',()=>socket.write(JSON.stringify({id,terminal,...msg})+'\n'));
    socket.on('data',data=>output+=data);
    socket.on('error',reject);
    socket.on('end',()=>resolve(output && JSON.parse(output)));
  });
  return {display,send,calls,id,file};
}
test('no remote, invalid terminal, or operator-disabled display', t => {
  fixture(t);
  for (const id of ['x','../t1','host:t1','']) {
    process.env.HC_TERMINAL_ID = id;
    assert.equal(herdrPresenter({}),undefined);
  }
  process.env.HC_TERMINAL_ID = 't52'; process.env.PI_HERDR_PROMPTS = '0';
  assert.equal(herdrPresenter({}),undefined);
});

test('socket isolates terminals, exposes no verdict and rejects stale frames and unsupported actions', async t => {
  const dir = fixture(t);
  const a = await mount(t, dir,'t7z');
  const b = await mount(t, dir,'t8');
  assert.equal(statSync(dir).mode & 0o777,0o700);
  assert.doesNotMatch(readFileSync(a.file,'utf8'),/private|approve/);
  assert.equal(await a.send({id:b.id}),'');
  assert.equal(await a.send({terminal:'t8'}),'');
  const reply = await a.send();
  assert.deepEqual(reply.lines,frame.lines);
  assert.deepEqual(a.calls,[]);
  const ack = {visible:true,revision:reply.revision};
  await a.send({...ack,select:'confirm',approved:true});
  await a.send({...ack,select:'approveSession'});
  await a.send({...ack,select:'deny'});
  a.display.update({...frame,selected:'deny'});
  await a.send({...ack,select:'approve'});
  assert.deepEqual(a.calls,[true,true,true,'deny']);
  assert.deepEqual(b.calls,[]);
  await wait(1700);
  assert.equal(a.calls.at(-1),false);
  a.display.close();
  assert.ok(!existsSync(a.file));
  assert.ok(existsSync(b.file));
});

test('old dialogs cannot delete or answer a replacement for the same terminal', async t => {
  const dir = fixture(t);
  const old = await mount(t,dir,'t1');
  const next = await mount(t,dir,'t1');
  old.display.close();
  assert.ok(readFileSync(next.file,'utf8').startsWith(next.id));
  assert.equal(await next.send({id:old.id,visible:true,revision:1,select:'approve'}),'');
  assert.deepEqual(next.calls,[]);
});
