import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { checking, exec, focused, home, layout, props, readTextFile, run, theme } from 'herdr';

// No prompt text in process arguments, shared() (persistent), or the rendezvous file.
const client = `import json,socket,sys
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(.65)
    s.connect(sys.argv[1])
    s.sendall(sys.argv[2].encode()+b'\\n')
    sys.stdout.buffer.write(s.makefile('rb').read(262144))`;
const root = () => `${home()}/.cache/pi-herdr/prompts`;
const labels = { approve:'ALLOW ONCE', approveSession:'SESSION', approveSessionBoth:'BOTH', deny:'DENY',
  denyWithReason:'DENY + REASON', editPattern:'EDIT PATTERN', saveRule:'SAVE RULE…' };
const clean = text => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ');
function owner() {
  const f = focused();
  if (!f || !/^t[a-zA-Z0-9]+$/.test(f.terminal)) return null;
  return { terminal:f.terminal, key:JSON.stringify([f.space, f.tab, f.pane, f.terminal]) };
}
function block(node) {
  if (node?.id === 'pi-prompt') return node;
  for (const child of node?.children ?? []) {
    const found = block(child);
    if (found) return found;
  }
}
async function marker(terminal) {
  const raw = await readTextFile(`${root()}/${terminal}`);
  const [id, at] = (raw || '').split(':');
  return /^[0-9a-f-]{36}$/.test(id) && Math.abs(Date.now() - Number(at)) < 5500 ? id : null;
}

export default class Prompt extends View {
  init(_, cx) {
    this.controller = props()?.controller;
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(this.controller ? 250 : 400, tick => this.refresh(tick));
  }

  refresh(cx, click) {
    if (this.loading && !click) return;
    const target = owner();
    const seq = this.seq = (this.seq || 0) + 1;
    this.loading = true;
    cx.spawn(async task => {
      let id, frame;
      try {
        id = target && await marker(target.terminal);
        if (!id || this.controller || owner()?.key !== target.key) return;
        const current = this.frame;
        if (click && (click.frame !== current || click.frame.id !== id || click.frame.key !== target.key)) return;
        const panel = block(layout());
        const visible = !!panel && !panel.hidden && current?.id === id && current.key === target.key && this.painted === current;
        const message = { id, terminal:target.terminal, visible, revision:current?.revision, select:click?.action };
        const result = await exec('python3', ['-I', '-c', client, `${root()}/${id}`, JSON.stringify(message)], {timeout:1100});
        if (result.code !== 0) return;
        const data = JSON.parse(result.stdout);
        if (data.id === id && data.terminal === target.terminal && Array.isArray(data.actions) &&
            data.actions.length && Array.isArray(data.lines) && await marker(target.terminal) === id) {
          frame = {...data, key:target.key};
        }
      } catch { /* Leave the original TUI available when Herdr or the socket is unavailable. */ }
      finally {
        if (seq === this.seq) {
          this.loading = false;
          const same = target && owner()?.key === target.key;
          if (this.controller) {
            const panel = block(layout());
            if (panel && !!panel.hidden === !!(same && id)) run(same && id ? 'layout.show' : 'layout.hide', {id:'pi-prompt'});
          } else {
            this.frame = same ? frame : undefined;
            task.notify();
          }
        }
      }
    });
  }

  render() {
    const f = this.frame;
    if (this.controller || !f || f.key !== owner()?.key) return div();
    this.painted = f;
    const t = theme();
    const row = h_flex().items_center().gap(12).flex_none();
    row.child(div().bg(t.blocked).text_color(t.solid_foreground).px(8).py(3).font_bold().child('BLOCKED'))
      .child(div().font_bold().child(`${clean(f.tool || 'PI')} / ${clean(f.surface)}`.toUpperCase()))
      .child(div().flex_1().truncate().text_color(t.ansi6).child(clean(f.hint)))
      .child(div().text_color(t.muted).child('CTRL+O  FULL REQUEST'));
    const details = v_flex().id('facts').min_h(0).flex_1().overflow_y_scrollbar();
    for (const line of f.lines) {
      const text = clean(line);
      // The header already names these two fields. Keep every other row scrollable.
      const duplicate = /^(tool|surface)\s*:\s*(.*)$/i.exec(text);
      if (duplicate && duplicate[2] === (duplicate[1].toLowerCase() === 'tool' ? f.tool : f.surface)) continue;
      details.child(div().flex_none().text_color(/^\s*(why|external path)\s*:/i.test(text) ? t.ansi3 : t.foreground).child(text));
    }
    const buttons = h_flex().id('choices').flex_none().h(39).items_center().gap(8).overflow_x_scrollbar();
    for (const {action, label, key} of f.actions) {
      const active = f.selected === action;
      const color = action.startsWith('deny') ? t.blocked : t.foreground;
      const caption = action.startsWith('approveSession') ? clean(label) : labels[action] || clean(label);
      buttons.child(h_flex().id(`choice-${action}`).h(33).px(10).gap(7).flex_none().items_center().border(1)
        .border_color(active ? t.solid : color).bg(active ? t.solid : t.chrome)
        .text_color(active ? t.solid_foreground : color).cursor_pointer().tooltip(clean(label))
        .hover(el => el.border_color(t.ansi6)).on_mouse_down('left', (_, cx) => {
          cx.stop_propagation();
          if (this.frame === f && owner()?.key === f.key) this.refresh(cx, {frame:f, action});
        }).child(div().font_bold().child(clean(key).toUpperCase()))
        .child(div().max_w(275).truncate().child(caption)));
    }
    return v_flex().size_full().min_w(0).min_h(0).bg(t.chrome).text_color(t.foreground).text_size(13)
      .border(1).border_color(t.border).px(14).py(8).gap(5).child(row).child(details).child(buttons)
      .child(div().flex_none().text_size(11).text_color(t.muted).child('CLICK OR ↑/↓  SELECT     ENTER  REVIEW / CONFIRM IN PI     ESC  DENY'));
  }
}
