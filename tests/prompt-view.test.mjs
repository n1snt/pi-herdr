import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { herdrPresenter } from '../src/presenter.ts';

// Run the real mod (including its Python Unix client) against a small Herdr API.
const fixtures = {
  'gpui-kit': 'export class View {} export const div = globalThis.el;',
  'gpui-base': 'export const h_flex = globalThis.el, v_flex = globalThis.el;',
  herdr: 'export const {checking,exec,focused,home,layout,props,readTextFile,run,theme} = globalThis.host;',
};
const hooks = registerHooks({resolve(specifier, context, next) {
  if (!Object.hasOwn(fixtures, specifier)) return next(specifier,context);
  return {shortCircuit:true, url:'data:text/javascript,'+encodeURIComponent(fixtures[specifier])};
}});

test('paint and select only the matching live tab, reject late responses and hide on close', async t => {
  const dir = mkdtempSync('/tmp/ph-view-');
  const terminal = 't9x';
  const target = {terminal,space:'one',tab:'A',pane:'p1'};
  const panel = { id:'pi-prompt', hidden:true };
  let focused = target, controller = true, moveDuringRead = false, pending;
  process.env.HOME = dir;
  process.env.HC_TERMINAL_ID = terminal;
  delete process.env.PI_HERDR_PROMPTS;
  const {readFile} = await import('node:fs/promises');
  const clicks = {};
  globalThis.el = () => {
    let id;
    const el = new Proxy({}, {get:(_,prop)=>(...args)=>{
      if(prop==='id') id=args[0];
      if(prop==='on_mouse_down') clicks[id]=args[1];
      return el;
    }});
    return el;
  };
  globalThis.host = {
    checking:()=>false, focused:()=>focused,home:()=>dir,layout:()=>panel,props:()=>({controller}),theme:()=>({}),
    readTextFile:path=>readFile(path,'utf8'),run(cmd){panel.hidden=cmd==='layout.hide';},
    async exec(cmd,args){
      const {stdout}=await promisify(execFile)(cmd,args);
      if(moveDuringRead) focused={...target,space:'other',tab:'other'};
      return {code:0,stdout};
    },
  };
  const {default:Prompt}=await import('../mods/pi-herdr-prompt/main.js');
  hooks.deregister();
  const cx={spawn(fn){pending=fn(cx);},timer:{every(){}},notify(){},stop_propagation(){}};
  const selections=[];
  const d=herdrPresenter({visible(){},select:a=>selections.push(a)});
  t.after(()=>{d.close();rmSync(dir,{recursive:true,force:true});});
  d.update({lines:['surface : bash','example'],surface:'bash',selected:'deny',actions:[{action:'deny',key:'n',label:'No'}]});
  await wait(80);
  const watcher=new Prompt();watcher.init({},cx);await pending;
  assert.equal(panel.hidden,false);
  controller=false;
  const view=new Prompt();view.init({},cx);await pending;view.render();
  const click=clicks['choice-deny'];
  click({},cx);await pending;
  assert.deepEqual(selections,['deny']);
  moveDuringRead=true;view.refresh(cx);await pending;
  assert.equal(view.frame,undefined);
  click({},cx);await pending;
  assert.deepEqual(selections,['deny']);
  focused={...target,terminal:'t10',tab:'B'};watcher.refresh(cx);await pending;
  assert.equal(panel.hidden,true);
  focused=target;watcher.refresh(cx);await pending;
  assert.equal(panel.hidden,false);
  d.close();watcher.refresh(cx);await pending;
  assert.equal(panel.hidden,true);
});
