import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, checking, home, openOverlay, props, readTextFile, run, setAgentOrder, shared, spaces, theme, window } from "herdr";

const number = n => String(n).padStart(2, "0");
const icon = name => svg(`mods/workspace-chrome/${name}.svg`).size(14).flex_none();
const label = text => div().flex_1().min_w(0).truncate().child(text);
const priority = { blocked: 0, done: 1, working: 2, idle: 3 };

function badge(status) {
  const t = theme();
  const color = t[status];
  return div().border(1).border_color(color).bg(color).text_color(t.solid_foreground)
    .when(status === "blocked", el => el.loop("opacity", { from: 0.55, to: 1, period: 750 }))
    .font_bold().px(4).py(1).text_size(10).child(status.toUpperCase());
}

async function childrenFor(address) {
  try {
    const data = JSON.parse(await readTextFile(`${home()}/.cache/pi-herdr/${address}.json`));
    const now = Date.now();
    if (!data || !(Math.abs(now - data.at) < 15000)) return [];
    return data.rows.filter(row => typeof row.agent === "string" && Number.isFinite(row.startedAt)
      && Object.hasOwn(priority, row.status) && (!row.endedAt || now - row.endedAt < 10000))
      .map(row => {
        const sec = Math.max(0, Math.floor(((row.endedAt || now) - row.startedAt) / 1000));
        return { name: row.agent.toUpperCase(), status: row.status, time: `${Math.floor(sec / 60)}:${number(sec % 60)}` };
      });
  } catch { return []; }
}

function heading(title, count) {
  const t = theme();
  return h_flex().h(48).flex_none().items_center().px(10).gap(8).border_b(1).border_color(t.border)
    .child(div().font_bold().text_size(13).text_color(t.foreground).child(title))
    .child(div().text_color(t.dim).child(`/ ${number(count)}`));
}

function card(id, selected) {
  const t = theme();
  return v_flex().id(id).flex_none().gap(5).px(9).py(8).border(1).cursor_pointer()
    .border_color(selected ? t.foreground : t.dim)
    .bg(selected ? t.solid : t.chrome).text_color(selected ? t.solid_foreground : t.foreground)
    .hover(s => s.border_color(t.foreground).bg(selected ? t.muted : t.hover));
}

export default class Sidebar extends View {
  init(_props, cx) {
    this.scroll = ScrollHandle.new();
    this.childrenByAgent = {};
    this.collapsed = new Set();
    if (checking() || props()?.part === "spaces") return;
    this.timer = cx.timer.every(1000, tick => {
      if (this.loading) return;
      const local = agents().filter(a => /^t[a-zA-Z0-9]+$/.test(a.address) && (a.app === "pi" || a.program.name.toLowerCase() === "pi"));
      if (!local.length && !Object.keys(this.childrenByAgent).length) return;
      this.loading = true;
      tick.spawn(async task => {
        try {
          const next = {};
          for (const agent of local) {
            const rows = await childrenFor(agent.address);
            if (rows.length) next[agent.address] = rows;
          }
          if (JSON.stringify(next) !== JSON.stringify(this.childrenByAgent)) {
            this.childrenByAgent = next;
            task.notify();
          }
        } finally { this.loading = false; }
      });
    });
  }

  spaceRow(space) {
    const t = theme();
    const detail = [space.machine, space.branch].filter(Boolean).join(" / ");
    return card(`space-${space.id}`, space.active)
      .on_mouse_down("left", e => {
        this.drag = space;
        if (e.click_count === 2) run("space.rename", { id: space.id });
      })
      .on_mouse_up("left", () => {
        const from = this.drag;
        this.drag = null;
        if (from?.id === space.id) run("space.select", { id: space.id });
        else if (from && from.machine === space.machine) run("space.move", { id: from.id, index: space.index });
      })
      .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 200,
        height: 260, props: { tab: "space", target: { id: space.id } } }))
      .child(h_flex().items_center().gap(7).font_medium()
        .child(number(space.index)).child("/").child(label(space.name))
        .child(div().text_size(10).child(`${space.tabs.length} TAB${space.tabs.length === 1 ? "" : "S"}`)))
      .when(Boolean(detail), el => el.child(h_flex().items_center().gap(6).text_size(11)
        .text_color(space.active ? "#0e6272" : t.ansi6).child(icon("git-branch")).child(label(detail))));
  }

  agentRow(agent) {
    const t = theme();
    const ink = agent.focused ? t.solid_foreground : t.foreground;
    const name = agent.pane_name || agent.program.name;
    const tab = agent.tab_name === String(agent.tab_index) ? agent.space_name : agent.tab_name;
    const children = this.childrenByAgent[agent.address] || [];
    const collapsed = this.collapsed.has(agent.address);
    const row = card(`agent-${agent.address}`, agent.focused)
      .when(agent.status === "blocked", el => el.border_color(t.blocked))
      .on_click(() => run("pane.focus", { pane: agent.pane }))
      .child(h_flex().items_center().gap(6)
        .child(icon("terminal")).child(label(name.toUpperCase()))
        .child(badge(agent.status)))
      .child(h_flex().items_center().gap(6).text_size(11).text_color(agent.focused ? ink : t.muted)
        .child(label(`${number(agent.tab_index)} / ${tab}`))
        .when(children.length > 0, el => el.child(div().id(`children-${agent.address}`).font_bold()
          .tooltip(collapsed ? "Show subagents" : "Hide subagents")
          .on_click((_, cx) => {
            cx.stop_propagation();
            if (collapsed) this.collapsed.delete(agent.address);
            else this.collapsed.add(agent.address);
            cx.notify();
          }).child(`${collapsed ? "+" : "−"} ${number(children.length)}`)))
        .child(div().id(`pin-${agent.address}`).tooltip(agent.pinned ? "Unpin" : "Pin")
          .on_click((_, cx) => {
            cx.stop_propagation();
            run("terminal.pin", { terminal: agent.address, pinned: !agent.pinned });
          }).child(icon(agent.pinned ? "pin-off" : "pin"))));
    if (!collapsed) children.forEach((child, i) => {
      row.child(h_flex().items_center().gap(5).text_size(11).text_color(ink)
        .child(i === children.length - 1 ? "└─" : "├─").child(label(child.name))
        .child(child.time).child(badge(child.status)));
    });
    return row;
  }

  render() {
    const t = theme();
    const panel = v_flex().size_full().min_h(0).text_color(t.foreground).text_size(12);
    const list = v_flex().id("list").flex_1().min_h(0).p(10).gap(7)
      .overflow_y_scrollbar().mode("hover").track_scroll(this.scroll);
    let selected;
    if (props()?.part === "spaces") {
      const items = spaces();
      const header = heading("SPACES", items.length);
      // Keep the macOS window controls clear without adding an empty title bar.
      if (window()?.platform === "macos" && !window().fullscreen) header.pl(88);
      panel.child(header);
      list.children(items.map(space => this.spaceRow(space)));
      selected = items.findIndex(space => space.active);
    } else {
      const items = agents();
      const grouped = shared("agents.sort") === "grouped";
      items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (grouped
        ? a.space_name.localeCompare(b.space_name) : priority[a.status] - priority[b.status] || b.seq - a.seq));
      setAgentOrder(items.map(agent => agent.address));
      const total = items.reduce((n, agent) => n + (this.childrenByAgent[agent.address]?.length || 0), items.length);
      panel.child(heading("AGENTS", total));
      let group;
      let index = 0;
      for (const agent of items) {
        const title = agent.pinned ? "PINNED" : grouped ? agent.space_name.toUpperCase() : null;
        if (title && title !== group) {
          list.child(div().text_size(11).text_color(t.ansi6).child(`// ${title}`));
          index++;
        }
        group = title;
        if (agent.focused) selected = index;
        list.child(this.agentRow(agent));
        index++;
      }
      if (!items.length) list.child(div().text_color(t.dim).child("NO ACTIVE AGENTS"));
    }
    if (selected >= 0 && selected !== this.selected) this.scroll.scroll_to_item(selected);
    this.selected = selected;
    return panel.child(list);
  }
}
