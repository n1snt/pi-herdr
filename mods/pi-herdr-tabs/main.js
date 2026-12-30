import { View, div } from 'gpui-kit';
import { h_flex, v_flex, ScrollHandle } from 'gpui-base';
import { checking, home, props, readTextFile, theme } from 'herdr';

function elapsed(start, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export default class SubagentTabs extends View {
  init(_, cx) {
    this.tabs = new Map();
    const owner = props()?.owner;
    // Exercise the populated rendering path in `herdr-app check` without file I/O.
    if (checking()) return this.update([
      { key: 'fleet-1', agent: 'scout', startedAt: Date.now(),
        stats: { tools: [{ name: 'read', at: Date.now() }], toolCount: 1, turns: 1, current: 'grep' } },
      { key: 'fleet-2', agent: 'worker', startedAt: Date.now() },
    ]);
    if (!/^t[a-zA-Z0-9]+$/.test(owner)) return;
    const path = `${home()}/.cache/pi-herdr/${owner}.json`;
    const poll = tick => {
      if (this.loading) return;
      this.loading = true;
      tick.spawn(async task => {
        try {
          const data = JSON.parse(await readTextFile(path));
          this.update(Math.abs(Date.now() - data.at) < 15000 ? data.panels || [] : []);
        } catch { this.update([]); }
        finally { this.loading = false; task.notify(); }
      });
    };
    this.timer = cx.timer.every(500, poll);
    poll(cx);
  }

  update(entries) {
    const next = new Map();
    for (const entry of entries) {
      const { key, activity, stats, startedAt } = entry;
      const tab = this.tabs.get(key) || { scroll: ScrollHandle.new(), history: [] };
      const tools = stats?.tools || [];
      const previous = tab.entry?.stats;
      const append = (text, at, id) => tab.history.push({ text, time: elapsed(startedAt, at), id });
      // Completed tools persist between polls. Preserve repeated invocations of the same tool.
      const seen = new Set(tab.history.map(row => row.id));
      const occurrences = new Map();
      tools.forEach(({ name, at }, index) => {
        const stamp = `${at ?? (stats.toolCount - tools.length + index)}:${name}`;
        const n = (occurrences.get(stamp) || 0) + 1;
        occurrences.set(stamp, n);
        const id = `${stamp}:${n}`;
        if (!seen.has(id)) append(`· ${name}`, at, id);
      });
      if (activity && activity !== tab.entry?.activity) append(activity);
      if (!tools.length && stats?.toolCount && stats.toolCount !== previous?.toolCount) {
        append(`${stats.toolCount} tool calls`);
      }
      if (!tab.history.length) append('Agent started', startedAt);
      const changed = tab.latest !== tab.history[tab.history.length - 1];
      tab.latest = tab.history[tab.history.length - 1];
      if (tab.history.length > 100) tab.history.splice(0, tab.history.length - 100);
      if (changed && !tab.paused) tab.scroll.scroll_to_item(tab.history.length - 1);
      tab.entry = entry;
      next.set(key, tab);
    }
    this.tabs = next;
    if (!next.has(this.selected)) this.selected = next.keys().next().value;
  }

  render() {
    const t = theme();
    const panel = v_flex().size_full().min_h(0).text_size(12).bg(t.chrome).text_color(t.foreground);
    const active = this.tabs.get(this.selected);
    if (!active) return panel.child(div().p(12).text_color(t.muted).child('NO ACTIVE SUBAGENTS'));
    const bar = h_flex().flex_none().flex_wrap().gap(4).p(8).border_b(1).border_color(t.border);
    for (const [key, tab] of this.tabs) {
      const { agent, label } = tab.entry;
      const selected = key === this.selected;
      const suffix = key.replace(/^fleet-/, '');
      bar.child(h_flex().id(`tab-${key}`).flex_none().items_center().gap(5).px(8).py(6)
        .cursor_pointer().border(1).border_color(selected ? t.foreground : t.border)
        .bg(selected ? t.solid : t.chrome).text_color(selected ? t.solid_foreground : t.foreground)
        .hover(s => s.border_color(t.foreground)).tooltip(label || agent)
        .on_click((_, cx) => { this.selected = key; cx.notify(); })
        .child(div().text_color(t.working).child('●')).child(`${agent.toUpperCase()} ${suffix}`));
    }
    const { agent, label, tokens, startedAt, key, stats } = active.entry;
    panel.child(bar).child(v_flex().px(12).py(10).gap(6).flex_none().border_b(1).border_color(t.border)
      .child(div().font_bold().whitespace_normal().child(label || agent))
      .child(h_flex().gap(10).text_size(11).text_color(t.muted)
        .child(div().text_color(t.working).child('LIVE')).child(elapsed(startedAt))
        .child(`${tokens || 0} TOKENS`)
        .when(!!stats, el => el.child(`${stats.toolCount} TOOLS`))
        .when(!!stats?.turns, el => el.child(`${stats.turns} TURNS`)))
      .when(!!stats?.current, el => el.child(div().text_color(t.working).child(`Running ${stats.current}`))));
    const scroll = active.scroll;
    const list = v_flex().id(`activity-${key}`).flex_1().min_h(0).gap(10).p(12)
      .overflow_y_scroll().track_scroll(scroll).on_scroll_wheel((_, cx) => {
        cx.timer.after(16, () => {
          active.paused = scroll.content_size().height - scroll.viewport_size().height - scroll.offset().y > 4;
        });
      });
    active.history.forEach(({ text, time }, i) => {
      const current = i === active.history.length - 1;
      list.child(h_flex().flex_none().gap(9).items_start()
        .child(div().text_color(current ? t.working : t.dim).child(time))
        .child(div().flex_1().min_w(0).whitespace_normal().text_color(current ? t.foreground : t.muted).child(text)));
    });
    return panel.child(list);
  }
}
